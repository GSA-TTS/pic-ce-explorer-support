const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { credentialsMatch } = require('./hosting.cjs');

const SESSION_COOKIE = '__Host-doe-review';
const FORM_COOKIE = '__Host-review-login';
const SESSION_MS = 8 * 60 * 60 * 1000;
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function cookies(header = '') {
  return Object.fromEntries(header.split(';').map(pair => { const at = pair.indexOf('='); return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()]; }).filter(([key]) => key));
}
function sameToken(a, b) { return typeof a === 'string' && typeof b === 'string' && /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b)); }
function cookie(name, value, age) { return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`; }

function body(req, limit = 8192) {
  return (async () => {
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > limit) return null; chunks.push(chunk); }
    return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  })();
}
function redirect(res, location) { res.writeHead(303, {Location:location,'Cache-Control':'no-store'}); res.end(); }
function prune(map, now) {
  for (const [key, expiry] of map) if (expiry <= now()) map.delete(key);
  while (map.size >= 1000) map.delete(map.keys().next().value);
}

// One instance per agency: it holds that agency's sessions and guards its
// pages. `basePath` (e.g. "/epa") is the agency's address; `loginPath` is the
// shared sign-in page. Each agency has its own cookie name, so a session for
// one agency never opens another.
function createAuthentication(config, { csrfToken, now = Date.now, basePath = '', loginPath = '/login', sessionCookie = SESSION_COOKIE } = {}) {
  const sessions = new Map();
  const home = basePath + '/';
  const signedIn = supplied => sessions.has(supplied[sessionCookie]) && sessions.get(supplied[sessionCookie]) > now();
  // Start a session, replacing any the browser already holds. Returns the Set-Cookie value.
  function open(supplied = {}) {
    prune(sessions, now);
    sessions.delete(supplied[sessionCookie]);
    const id = randomBytes(32).toString('hex'); sessions.set(id, now() + SESSION_MS);
    return cookie(sessionCookie, id, SESSION_MS / 1000);
  }
  async function protect(req, res, url) {
    if (!config.hosted) return false;
    res.setHeader('Cache-Control','no-store');
    const supplied = cookies(req.headers.cookie);
    const sessionId = supplied[sessionCookie];
    const active = signedIn(supplied);
    // Old per-agency sign-in addresses lead to the shared page.
    if (req.method === 'GET' && basePath && url.pathname === '/login') { redirect(res, active ? home : loginPath); return true; }
    if (req.method === 'POST' && url.pathname === '/logout' && active) {
      if (req.headers.origin !== config.origin || req.headers['x-review-token'] !== csrfToken) {
        res.writeHead(403,{'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Invalid sign-out request'})); return true;
      }
      sessions.delete(sessionId);
      res.setHeader('Set-Cookie',cookie(sessionCookie,'',0)); redirect(res,loginPath); return true;
    }
    if (active) return false;
    if (sessionId) { sessions.delete(sessionId); res.setHeader('Set-Cookie',cookie(sessionCookie,'',0)); }
    if (req.method === 'GET' && !url.pathname.startsWith('/api/') && req.headers['sec-fetch-dest'] !== 'iframe') redirect(res,loginPath);
    else { res.writeHead(401,{'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Please sign in to continue.',login:loginPath})); }
    return true;
  }
  return { protect, open, signedIn, home };
}

// The one sign-in page. `accounts` is a list of { config, auth }: the username
// and password decide which agency's workspace opens.
function createSignIn(accounts, { origin, now = Date.now, attemptLimit = 60, loginPath = '/login', formCookie = FORM_COOKIE } = {}) {
  const forms = new Map();
  let attempts = 0, windowStart = now();
  function loginPage(res, status = 200, error = '') {
    prune(forms, now);
    const nonce = randomBytes(32).toString('hex'); forms.set(nonce, now() + 10 * 60 * 1000);
    const template = fs.readFileSync(path.join(__dirname, 'web/login.html'), 'utf8');
    const html = template.replace('{{csrf}}', nonce).replace('{{action}}', escape(loginPath)).replace('{{error}}', error ? `<p class="error" role="alert">${escape(error)}</p>` : '');
    res.writeHead(status, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Set-Cookie':cookie(formCookie,nonce,600)});
    res.end(html);
  }
  // Handles the sign-in page and its stylesheet; returns false for any other request.
  async function handle(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/login.css') {
      res.writeHead(200, {'Content-Type':'text/css; charset=utf-8','X-Content-Type-Options':'nosniff'});
      res.end(fs.readFileSync(path.join(__dirname,'web/login.css'))); return true;
    }
    if (url.pathname !== loginPath || !['GET','POST'].includes(req.method)) return false;
    const supplied = cookies(req.headers.cookie);
    if (req.method === 'GET') {
      // A browser signed in to exactly one agency goes straight back to it.
      const current = accounts.filter(account => account.auth.signedIn(supplied));
      if (current.length === 1) redirect(res, current[0].auth.home); else loginPage(res);
      return true;
    }
    if (now() - windowStart >= 60000) { windowStart = now(); attempts = 0; }
    if (++attempts > attemptLimit) { res.setHeader('Retry-After','60'); loginPage(res,429,'Too many sign-in attempts. Please wait a minute and try again.'); return true; }
    if (req.headers.origin !== origin || !String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded')) {
      loginPage(res,403,'Please open the sign-in page and try again.'); return true;
    }
    const fields = await body(req);
    if (!fields) { loginPage(res,413,'Sign-in details are too long.'); return true; }
    const nonce = supplied[formCookie];
    const formValid = forms.has(nonce) && forms.get(nonce) > now() && sameToken(fields.get('csrf'), nonce);
    forms.delete(nonce);
    if (!formValid) { loginPage(res,403,'Your sign-in page expired. Please try again.'); return true; }
    // Every account is compared, so timing does not show which usernames exist.
    const matches = accounts.filter(account => credentialsMatch(fields.get('username'), fields.get('password'), account.config));
    if (matches.length !== 1) { loginPage(res,401,'The username or password is incorrect. Please try again.'); return true; }
    res.setHeader('Set-Cookie',[matches[0].auth.open(supplied),cookie(formCookie,'',0)]);
    redirect(res, matches[0].auth.home); return true;
  }
  return { handle };
}

module.exports = { createAuthentication, createSignIn, SESSION_COOKIE, FORM_COOKIE, SESSION_MS, body, cookie, cookies, escape, prune, sameToken };
