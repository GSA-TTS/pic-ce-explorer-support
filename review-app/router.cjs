const fs = require('node:fs');
const path = require('node:path');
const { fail, json } = require('./workspace.cjs');

const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);

// Routes /<code>/... to that agency's workspace and, when hosted, /login to the
// shared sign-in and /access to the sign-in look-up. `entries` maps an agency code to { workspace, auth };
// `port()` gives the local listening port.
function createRouter({ hosting, entries, signIn, access, port }) {
  function chooser(res) {
    const links = [...entries.values()].map(({ workspace: { agency } }) => `<li><a href="/${agency.code}/">${escape(agency.name)} (${escape(agency.abbreviation)})</a></li>`).join('');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'" });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CE Content Review</title><link rel="stylesheet" href="/login.css"><link rel="icon" href="data:,"></head><body><header><span class="brand-mark" aria-hidden="true">↔</span><div>ENVIRONMENTAL REVIEW EXCHANGE<small>Agency content review</small></div></header><main><span class="eyebrow">STAKEHOLDER REVIEW PILOT</span><h1>Choose an agency to review</h1><p>Each agency has its own review workspace.</p><ul>${links}</ul></main></body></html>`);
  }

  return async function handle(req, res) {
    try {
      // Health reveals no data. Everything else, including assets/exports, is gated.
      if (req.method === 'GET' && req.url === '/healthz') {
        if (hosting.hosted) await Promise.all([...entries.values()].map(e => e.workspace.read()));
        return json(res, 200, { ok: true });
      }
      const legacy = hosting.legacy[req.headers.host];
      if (legacy) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw fail('This address has moved', 403);
        res.writeHead(301, { Location: `${hosting.origin}/${legacy}${req.url}`, 'Cache-Control': 'no-store' }); return res.end();
      }
      const hosts = hosting.hosted ? new Set([hosting.host]) : new Set([`127.0.0.1:${port()}`, `localhost:${port()}`]);
      if (!hosts.has(req.headers.host)) throw fail('Unexpected host', 403);
      if (hosting.hosted && req.headers['x-forwarded-proto'] !== 'https') throw fail('HTTPS required', 403);
      if (hosting.hosted) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      const origin = hosting.origin || `http://${req.headers.host}`;
      const url = new URL(req.url, origin);
      // Hosted: one sign-in page sends each user to their agency. Local: no sign-in, so list the agencies.
      if (hosting.hosted) {
        if (req.method === 'GET' && url.pathname === '/') { res.writeHead(303, { Location: '/login', 'Cache-Control': 'no-store' }); return res.end(); }
        if (await signIn.handle(req, res, url)) return;
        if (access && await access.handle(req, res, url)) return;
      } else {
        if (req.method === 'GET' && url.pathname === '/') return chooser(res);
        if (req.method === 'GET' && url.pathname === '/login.css') {
          res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
          return res.end(fs.readFileSync(path.join(__dirname, 'web/login.css')));
        }
      }
      const [, code, ...rest] = url.pathname.split('/');
      const entry = entries.get(code);
      if (!entry) {
        // Hosted: an old or mistyped page address leads to sign-in instead of an error.
        if (hosting.hosted && req.method === 'GET' && rest[0] !== 'api') { res.writeHead(303, { Location: '/login', 'Cache-Control': 'no-store' }); return res.end(); }
        throw fail('Not found', 404);
      }
      if (!rest.length) { res.writeHead(301, { Location: `/${code}/${url.search}` }); return res.end(); }
      const inner = new URL('/' + rest.join('/') + url.search, origin);
      if (await entry.auth.protect(req, res, inner)) return;
      await entry.workspace.handle(req, res, inner, origin);
    } catch (error) {
      json(res, error.status || 400, { error: error.message, errors: error.errors || [] });
    }
  };
}

module.exports = { createRouter };
