const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { body, cookie, cookies, escape, prune, sameToken } = require('./auth.cjs');

const ACCESS_COOKIE = '__Host-review-access';
const NO_MATCH = 'We do not have that email address on file. Check the spelling, or ask the person who invited you to add it.';

// Email addresses ignore case and surrounding spaces.
function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email) ? email : null;
}

// Reads lines such as "DOI, first@agency.gov; second@agency.gov" into
// { agency, email } pairs. Each line names one agency (code or abbreviation)
// and one or more addresses, in any order. Blank lines, lines starting with #
// and an "agency,email" heading are skipped.
function parseLines(text, agencies) {
  const byName = new Map(agencies.flatMap(a => [[a.code.toLowerCase(), a.code], [a.abbreviation.toLowerCase(), a.code]]));
  const pairs = [], errors = [];
  String(text).split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^(agency|workspace)\s*[,\t;]\s*e-?mails?$/i.test(line)) return;
    const parts = line.split(/[\s,;]+/).filter(Boolean);
    const names = parts.filter(part => !part.includes('@'));
    const emails = parts.filter(part => part.includes('@'));
    const code = names.length === 1 ? byName.get(names[0].toLowerCase()) : null;
    const bad = emails.find(email => !normalizeEmail(email));
    if (!code) errors.push(`line ${index + 1}: expected one agency code or abbreviation, found "${names.join(' ')}"`);
    else if (!emails.length || bad) errors.push(`line ${index + 1}: ${bad ? `"${bad}" is not an email address` : 'no email address'}`);
    else for (const email of emails) pairs.push({ agency: code, email: normalizeEmail(email) });
  });
  return { pairs, errors };
}

// Which agencies each email address may look up. The addresses live in the
// database, never in this repository.
class PostgresAccessList {
  constructor(pool) { this.pool = pool; }
  async initialize() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS public.review_access_emails (
      email text NOT NULL, agency_code text NOT NULL,
      added_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (email, agency_code)
    )`);
  }
  async lookup(email) {
    const result = await this.pool.query('SELECT agency_code FROM public.review_access_emails WHERE email = $1', [email]);
    return result.rows.map(row => row.agency_code);
  }
  async add(pairs) {
    let added = 0;
    for (const { email, agency } of pairs) added += (await this.pool.query('INSERT INTO public.review_access_emails (email, agency_code) VALUES ($1, $2) ON CONFLICT DO NOTHING', [email, agency])).rowCount;
    return added;
  }
  async remove(pairs) {
    let removed = 0;
    for (const { email, agency } of pairs) removed += (await this.pool.query('DELETE FROM public.review_access_emails WHERE email = $1 AND agency_code = $2', [email, agency])).rowCount;
    return removed;
  }
  async list() {
    return (await this.pool.query('SELECT agency_code AS agency, email FROM public.review_access_emails ORDER BY agency_code, email')).rows;
  }
}

// For tests and local trials.
class MemoryAccessList {
  constructor(pairs = []) { this.pairs = pairs; }
  async initialize() {}
  async lookup(email) { return this.pairs.filter(pair => pair.email === email).map(pair => pair.agency); }
}

// The "look up your sign-in" page. A reviewer enters an email address; if it is
// on file, the page shows the username and password of each agency workspace it
// belongs to. `accounts` is a list of { config, auth }, as for sign-in.
function createAccess(accounts, list, { origin, now = Date.now, attemptLimit = 20, accessPath = '/access', loginPath = '/login' } = {}) {
  const forms = new Map();
  let attempts = 0, windowStart = now();
  function page(res, status = 200, { error = '', found = [] } = {}) {
    prune(forms, now);
    const nonce = randomBytes(32).toString('hex'); forms.set(nonce, now() + 10 * 60 * 1000);
    const result = found.length ? `<section class="result" role="status"><h2>Your sign-in${found.length > 1 ? 's' : ''}</h2>${found.map(({ config }) => `<dl><dt>Workspace</dt><dd>${escape(config.name)}</dd><dt>Username</dt><dd><code>${escape(config.username)}</code></dd><dt>Password</dt><dd><code>${escape(config.password)}</code></dd></dl>`).join('')}<p><a href="${escape(loginPath)}">Go to sign in</a></p></section>` : '';
    const html = fs.readFileSync(path.join(__dirname, 'web/access.html'), 'utf8')
      .replace('{{csrf}}', nonce).replace('{{action}}', escape(accessPath)).replace('{{login}}', escape(loginPath))
      .replace('{{error}}', error ? `<p class="error" role="alert">${escape(error)}</p>` : '').replace('{{result}}', () => result);
    res.writeHead(status, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Set-Cookie':cookie(ACCESS_COOKIE,nonce,600)});
    res.end(html);
  }
  // Handles the look-up page; returns false for any other request.
  async function handle(req, res, url) {
    if (url.pathname !== accessPath || !['GET','POST'].includes(req.method)) return false;
    if (req.method === 'GET') { page(res); return true; }
    if (now() - windowStart >= 60000) { windowStart = now(); attempts = 0; }
    if (++attempts > attemptLimit) { res.setHeader('Retry-After','60'); page(res,429,{error:'Too many look-ups. Please wait a minute and try again.'}); return true; }
    if (req.headers.origin !== origin || !String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded')) {
      page(res,403,{error:'Please open this page and try again.'}); return true;
    }
    const fields = await body(req);
    if (!fields) { page(res,413,{error:'That entry is too long.'}); return true; }
    const nonce = cookies(req.headers.cookie)[ACCESS_COOKIE];
    const formValid = forms.has(nonce) && forms.get(nonce) > now() && sameToken(fields.get('csrf'), nonce);
    forms.delete(nonce);
    if (!formValid) { page(res,403,{error:'This page expired. Please try again.'}); return true; }
    const email = normalizeEmail(fields.get('email'));
    const codes = email ? await list.lookup(email) : [];
    const found = accounts.filter(account => codes.includes(account.config.code));
    if (found.length) page(res,200,{found}); else page(res,404,{error:NO_MATCH});
    return true;
  }
  return { handle };
}

module.exports = { createAccess, PostgresAccessList, MemoryAccessList, normalizeEmail, parseLines, ACCESS_COOKIE };
