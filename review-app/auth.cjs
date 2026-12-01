const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { credentialsMatch } = require('./hosting.cjs');

const SESSION_COOKIE = '__Host-doe-review';
const FORM_COOKIE = '__Host-doe-login';
const SESSION_MS = 8 * 60 * 60 * 1000;
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function cookies(header = '') {
  return Object.fromEntries(header.split(';').map(pair => { const at = pair.indexOf('='); return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()]; }).filter(([key]) => key));
}
function sameToken(a, b) { return typeof a === 'string' && typeof b === 'string' && /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b)); }
function cookie(name, value, age) { return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`; }

// One instance per agency. `config` holds that agency's credentials plus the
// hosted origin; `basePath` (e.g. "/epa") prefixes every redirect. Each agency
// has its own cookie names, so a session for one agency never opens another.
function createAuthentication(config, { csrfToken, now = Date.now, attemptLimit = 60, basePath = '', sessionCookie = SESSION_COOKIE, formCookie = FORM_COOKIE } = {}) {
  const sessions = new Map(), forms = new Map();
  let attempts = 0, windowStart = now();
  function prune(map) {
    for (const [key, expiry] of map) if (expiry <= now()) map.delete(key);
    while (map.size >= 1000) map.delete(map.keys().next().value);
  }
  function redirect(res, location = basePath + '/') { res.writeHead(303, {Location:location,'Cache-Control':'no-store'}); res.end(); }
  function loginPage(res, status = 200, error = '') {
    prune(forms);
    const nonce = randomBytes(32).toString('hex'); forms.set(nonce, now() + 10 * 60 * 1000);
    const template = fs.readFileSync(path.join(__dirname, 'web/login.html'), 'utf8');
    const html = template.replace('{{csrf}}', nonce).replace('{{username}}', escape(config.username)).replace('{{error}}', error ? `<p class="error" role="alert">${escape(error)}</p>` : '')
      .replaceAll('{{base}}', escape(basePath)).replaceAll('{{agency}}', escape(config.abbreviation || 'DOE'));
    res.writeHead(status, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Set-Cookie':cookie(formCookie,nonce,600)});
    res.end(html);
  }
  async function protect(req, res, url) {
    if (!config.hosted) return false;
    res.setHeader('Cache-Control','no-store');
    const supplied = cookies(req.headers.cookie);
    if (req.method === 'GET' && url.pathname === '/login.css') {
      res.writeHead(200, {'Content-Type':'text/css; charset=utf-8','X-Content-Type-Options':'nosniff'});
      res.end(fs.readFileSync(path.join(__dirname,'web/login.css'))); return true;
    }
    const sessionId = supplied[sessionCookie];
    const signedIn = sessions.has(sessionId) && sessions.get(sessionId) > now();
    if (req.method === 'GET' && url.pathname === '/login') {
      if (signedIn) redirect(res); else loginPage(res);
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/login') {
      if (now() - windowStart >= 60000) { windowStart = now(); attempts = 0; }
      if (++attempts > attemptLimit) { res.setHeader('Retry-After','60'); loginPage(res,429,'Too many sign-in attempts. Please wait a minute and try again.'); return true; }
      if (req.headers.origin !== config.origin || !String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded')) {
        loginPage(res,403,'Please open the sign-in page and try again.'); return true;
      }
      let size = 0; const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) { loginPage(res,413,'Sign-in details are too long.'); return true; }
        chunks.push(chunk);
      }
      const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      const nonce = supplied[formCookie];
      const formValid = forms.has(nonce) && forms.get(nonce) > now() && sameToken(body.get('csrf'), nonce);
      forms.delete(nonce);
      if (!formValid) { loginPage(res,403,'Your sign-in page expired. Please try again.'); return true; }
      if (!credentialsMatch(body.get('username'), body.get('password'), config)) { loginPage(res,401,'The username or password is incorrect. Please try again.'); return true; }
      prune(sessions);
      if (sessionId) sessions.delete(sessionId);
      const nextId = randomBytes(32).toString('hex'); sessions.set(nextId, now() + SESSION_MS);
      res.setHeader('Set-Cookie',[cookie(sessionCookie,nextId,SESSION_MS / 1000),cookie(formCookie,'',0)]);
      redirect(res); return true;
    }
    if (req.method === 'POST' && url.pathname === '/logout' && signedIn) {
      if (req.headers.origin !== config.origin || req.headers['x-review-token'] !== csrfToken) {
        res.writeHead(403,{'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Invalid sign-out request'})); return true;
      }
      sessions.delete(sessionId);
      res.setHeader('Set-Cookie',cookie(sessionCookie,'',0)); redirect(res,basePath + '/login'); return true;
    }
    if (signedIn) return false;
    if (sessionId) { sessions.delete(sessionId); res.setHeader('Set-Cookie',cookie(sessionCookie,'',0)); }
    if (req.method === 'GET' && !url.pathname.startsWith('/api/') && req.headers['sec-fetch-dest'] !== 'iframe') redirect(res,basePath + '/login');
    else { res.writeHead(401,{'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Please sign in to continue.',login:basePath + '/login'})); }
    return true;
  }
  return { protect };
}

module.exports = { createAuthentication, SESSION_COOKIE, FORM_COOKIE, SESSION_MS };
