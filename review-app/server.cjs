const http = require('node:http');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createProduction } = require('./production.cjs');
const { configuration, databaseOptions } = require('./hosting.cjs');
const { createAuthentication, createSignIn } = require('./auth.cjs');
const { createAccess, PostgresAccessList } = require('./access.cjs');
const { FileStore, PostgresStore } = require('./store.cjs');
const { createWorkspace, json } = require('./workspace.cjs');
const { createRouter } = require('./router.cjs');

const ROOT = __dirname;
const UPSTREAM = path.resolve(process.env.CE_SITE_PATH || path.join(ROOT, 'ce-explorer'));
const DATA = path.resolve(process.env.REVIEW_DATA_DIR || path.join(ROOT, '.local'));
const hosting = configuration();
let PORT = Number(process.env.PORT || process.env.REVIEW_PORT || 4317);
const site = createProduction(UPSTREAM);
const pool = hosting.hosted ? new (require('pg').Pool)(databaseOptions()) : null;
let upstreamCommit = process.env.REVIEW_UPSTREAM_COMMIT || 'unknown';
if (upstreamCommit === 'unknown') try { upstreamCommit = require('node:fs').readFileSync(path.join(UPSTREAM, 'VERSION'), 'utf8').trim(); } catch {}

// Each enabled agency gets its own workspace, session cookie and saved review.
// One sign-in page serves them all: the username decides which agency opens.
const entries = new Map();
const ownWorkspaces = new Set(hosting.agencies.filter(a => a.enabled).map(a => a.abbreviation));
for (const agency of hosting.agencies.filter(a => a.enabled)) {
  const token = randomBytes(32).toString('hex');
  const store = pool ? new PostgresStore(pool, agency.workspace) : new FileStore(path.join(DATA, agency.localData ?? agency.code));
  entries.set(agency.code, {
    workspace: createWorkspace({ agency, upstream: UPSTREAM, store, site, hosted: hosting.hosted, token, upstreamCommit, ownWorkspaces }),
    config: agency,
    auth: createAuthentication({ ...agency, hosted: hosting.hosted, origin: hosting.origin }, { csrfToken: token, basePath: `/${agency.code}`, sessionCookie: `__Host-review-${agency.code}` }),
  });
}
const signIn = createSignIn([...entries.values()], { origin: hosting.origin });
// Hosted only: reviewers look up their agency's sign-in by email address.
const accessList = pool ? new PostgresAccessList(pool) : null;
const access = accessList ? createAccess([...entries.values()], accessList, { origin: hosting.origin }) : null;
const handle = createRouter({ hosting, entries, signIn, access, port: () => PORT });
let queue = Promise.resolve();

async function start() {
  await accessList?.initialize();
  // Each agency's file is checked before the app listens. Four at a time keeps startup short.
  const waiting = [...entries.values()];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let next; (next = waiting.shift());) await next.workspace.start(); }));
  const server = http.createServer((req, res) => {
    // Requests are handled one at a time, and checking an edit can take seconds.
    // The platform restarts an app whose health check is slow, so answer it at once.
    if (req.method === 'GET' && req.url === '/healthz') return json(res, 200, { ok: true });
    queue = queue.then(() => handle(req, res)).catch(() => { if (!res.headersSent) json(res, 500, { error: 'Review request failed' }); });
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.listen(PORT, hosting.bind, () => {
    PORT = server.address().port;
    const base = hosting.origin || `http://127.0.0.1:${PORT}`;
    console.log(`Content review: ${base}`);
    for (const { workspace } of entries.values()) console.log(`  ${workspace.agency.abbreviation}: ${base}${workspace.base}/ · source untouched: ${workspace.sourcePath}`);
    const skipped = hosting.agencies.filter(a => !a.enabled).map(a => a.abbreviation);
    if (skipped.length) console.log(`  Not served (no REVIEW_PASSWORD_<AGENCY>): ${skipped.join(', ')}`);
    console.log(`Storage: ${hosting.hosted ? 'PostgreSQL / public.doe_content_reviews' : DATA}`);
  });
  process.on('SIGTERM', () => { server.close(async () => { await pool?.end(); process.exit(0); }); });
}
start().catch(error => { console.error(error.message); process.exitCode = 1; });
