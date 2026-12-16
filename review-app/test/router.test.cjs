const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { configuration } = require('../hosting.cjs');
const { createAuthentication, createSignIn } = require('../auth.cjs');
const { createRouter } = require('../router.cjs');
const { createAccess, MemoryAccessList } = require('../access.cjs');

const agencies = [
  { code: 'doe', abbreviation: 'DOE', name: 'U.S. Department of Energy', source: { upstream: 'doe.json' }, workspace: 'doe-pilot-v1' },
  { code: 'epa', abbreviation: 'EPA', name: 'U.S. Environmental Protection Agency', source: { file: 'epa.json' }, workspace: 'epa-pilot-v1' },
  { code: 'nasa', abbreviation: 'NASA', name: 'NASA', source: { file: 'nasa.json' }, workspace: 'nasa-pilot-v1' },
];
const passwords = { doe: 'doe-test-only-password-here', epa: 'epa-test-only-password-here' };

// Hosted mode with stub workspaces: exercises routing and the real shared sign-in.
async function fixture(t) {
  const hosting = configuration({ REVIEW_HOSTED: 'true', REVIEW_PUBLIC_ORIGIN: 'https://review.example', REVIEW_PASSWORD_DOE: passwords.doe, REVIEW_PASSWORD_EPA: passwords.epa, REVIEW_LEGACY_ORIGINS: 'https://doe-content-review.example=doe' }, agencies);
  const entries = new Map();
  for (const agency of hosting.agencies.filter(a => a.enabled)) {
    entries.set(agency.code, {
      workspace: { agency, read: async () => ({}), handle: async (req, res, url) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ agency: agency.code, path: url.pathname })); } },
      config: agency,
      auth: createAuthentication({ ...agency, hosted: true, origin: hosting.origin }, { csrfToken: `${agency.code}-token`, basePath: `/${agency.code}`, sessionCookie: `__Host-review-${agency.code}` }),
    });
  }
  const handle = createRouter({ hosting, entries, signIn: createSignIn([...entries.values()], { origin: hosting.origin }), access: createAccess([...entries.values()], new MemoryAccessList(), { origin: hosting.origin }), port: () => 0 });
  const server = http.createServer(handle);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const port = server.address().port;
  // fetch() drops a custom Host header, so use http.request directly.
  function request(route, { host = 'review.example', headers = {}, method = 'GET', body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ port, path: route, method, headers: { Host: host, 'X-Forwarded-Proto': 'https', ...headers } }, res => {
        const chunks = []; res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, headers: { get: name => res.headers[name] ?? null, getSetCookie: () => res.headers['set-cookie'] || [] }, text: async () => text, json: async () => JSON.parse(text) });
        });
      });
      req.on('error', reject); req.end(body === undefined ? undefined : String(body));
    });
  }
  async function signIn(username, password) {
    const page = await request('/login');
    const html = await page.text();
    const formCookie = page.headers.getSetCookie()[0].split(';')[0];
    const csrf = html.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    return request('/login', { method: 'POST', headers: { Origin: 'https://review.example', 'Content-Type': 'application/x-www-form-urlencoded', Cookie: formCookie }, body: new URLSearchParams({ csrf, username, password }) });
  }
  return { request, signIn };
}

test('the front page leads to one sign-in that names no agency, and unknown agencies are not found', async t => {
  const f = await fixture(t);
  const front = await f.request('/');
  assert.equal(front.status, 303);
  assert.equal(front.headers.get('location'), '/login');
  const page = await (await f.request('/login')).text();
  assert.match(page, /action="\/login"/);
  assert.doesNotMatch(page, /\b(doe|epa|nasa)\b/i, 'the sign-in page does not list agencies');
  assert.equal((await f.request('/nasa/api/session')).status, 404, 'an agency without a password is not served');
  assert.match(page, /href="\/access"/, 'the sign-in page links to the sign-in look-up');
  const lookUp = await f.request('/access');
  assert.equal(lookUp.status, 200);
  assert.match(await lookUp.text(), /action="\/access"/);
});

test('old links lead to the shared sign-in page', async t => {
  const f = await fixture(t);
  // Follow redirects by hand, switching host when the old DOE address sends us to the new one.
  async function lands(route, host = 'review.example') {
    for (let hops = 0; hops < 4; hops++) {
      const response = await f.request(route, { host });
      if (response.status < 300 || response.status >= 400) return { route, status: response.status };
      const next = new URL(response.headers.get('location'), `https://${host}`);
      host = next.host; route = next.pathname + next.search;
    }
    throw new Error('too many redirects');
  }
  for (const route of ['/', '/doe', '/doe/', '/doe/login', '/epa/login', '/epa/?ce=14', '/epa/exclusions/x.html', '/nasa/', '/nasa/login', '/no-such-page']) {
    assert.deepEqual(await lands(route), { route: '/login', status: 200 }, route);
  }
  for (const route of ['/', '/login', '/?ce=14']) {
    assert.deepEqual(await lands(route, 'doe-content-review.example'), { route: '/login', status: 200 }, `old DOE address ${route}`);
  }
});

test('the username decides which agency opens, and a session opens only that agency', async t => {
  const f = await fixture(t);
  for (const route of ['/epa/', '/epa/login']) {
    const anonymous = await f.request(route);
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get('location'), '/login');
  }
  assert.equal((await f.request('/epa/api/session')).status, 401);

  assert.equal((await f.signIn('epa', passwords.doe)).status, 401, "DOE's password does not open EPA");
  assert.equal((await f.signIn('nasa', passwords.doe)).status, 401, 'an agency without a password cannot sign in');
  const signedIn = await f.signIn('epa', passwords.epa);
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get('location'), '/epa/');
  const cookie = signedIn.headers.getSetCookie().find(c => c.startsWith('__Host-review-epa=')).split(';')[0];
  assert.equal((await f.request('/login', { headers: { Cookie: cookie } })).headers.get('location'), '/epa/', 'a signed-in browser goes back to its agency');

  const epa = await f.request('/epa/api/session', { headers: { Cookie: cookie } });
  assert.deepEqual(await epa.json(), { agency: 'epa', path: '/api/session' });
  assert.equal((await f.request('/doe/api/session', { headers: { Cookie: cookie } })).status, 401, "EPA's session does not open DOE");
  const doe = await f.signIn('doe', passwords.doe);
  assert.equal(doe.headers.get('location'), '/doe/');
  const doeCookie = doe.headers.getSetCookie().find(c => c.startsWith('__Host-review-doe=')).split(';')[0];
  assert.equal((await f.request('/epa/api/session', { headers: { Cookie: doeCookie } })).status, 401, "DOE's session does not open EPA");
});

test('the old DOE address redirects to /doe/, and hosted requests need the right host and HTTPS', async t => {
  const f = await fixture(t);
  const moved = await f.request('/api/session?x=1', { host: 'doe-content-review.example' });
  assert.equal(moved.status, 301);
  assert.equal(moved.headers.get('location'), 'https://review.example/doe/api/session?x=1');
  assert.equal((await f.request('/', { host: 'doe-content-review.example', method: 'POST' })).status, 403);
  assert.equal((await f.request('/', { host: 'elsewhere.example' })).status, 403);
  assert.equal((await f.request('/', { headers: { 'X-Forwarded-Proto': 'http' } })).status, 403);
  assert.equal((await f.request('/healthz', { host: 'anything.example' })).status, 200);
});
