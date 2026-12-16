const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { createAccess, MemoryAccessList, normalizeEmail, parseLines } = require('../access.cjs');

const ORIGIN = 'https://review.example';
const accounts = [
  { config: { code: 'doe', name: 'Department of Energy', username: 'doe', password: 'doe-test-only-password-long' } },
  { config: { code: 'hhs', name: 'Department of Health & Human Services', username: 'hhs', password: 'hhs-test-only-<password>-$&' } },
  { config: { code: 'hhs-fda', name: 'Food and Drug Administration', username: 'fda', password: 'fda-test-only-password-long' } },
];
const onFile = [
  { email: 'reviewer@doe.example', agency: 'doe' },
  { email: 'both@hhs.example', agency: 'hhs' }, { email: 'both@hhs.example', agency: 'hhs-fda' },
  { email: 'gone@nasa.example', agency: 'nasa' },
];

async function fixture(t, options = {}) {
  let time = 1000000;
  const access = createAccess(accounts, new MemoryAccessList(onFile), { origin: ORIGIN, now: () => time, ...options });
  const server = http.createServer(async (req, res) => {
    if (!await access.handle(req, res, new URL(req.url, ORIGIN))) { res.writeHead(404); res.end(); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (route, init = {}) => fetch(base + route, { redirect: 'manual', ...init });
  async function form() {
    const response = await request('/access');
    const html = await response.text();
    return { cookie: response.headers.getSetCookie()[0].split(';')[0], csrf: html.match(/name="csrf" value="([a-f0-9]+)"/)[1], html, response };
  }
  async function lookUp(email, { fields = {}, headers = {}, page } = {}) {
    page ??= await form();
    return request('/access', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: page.cookie, ...headers }, body: new URLSearchParams({ csrf: page.csrf, email, ...fields }) });
  }
  return { request, form, lookUp, advance: ms => { time += ms; } };
}

test('the page asks for an email address and shows no sign-in until one matches', async t => {
  const f = await fixture(t);
  const page = await f.form();
  assert.equal(page.response.status, 200);
  assert.equal(page.response.headers.get('cache-control'), 'no-store');
  assert.match(page.html, /name="email"/);
  for (const { config } of accounts) assert.ok(!page.html.includes(config.password));
  assert.equal((await f.request('/elsewhere')).status, 404);
});

test('an address on file shows its agency sign-in, whatever its case or spacing', async t => {
  const f = await fixture(t);
  const response = await f.lookUp('  Reviewer@DOE.example ');
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(html, /Department of Energy/);
  assert.match(html, /<code>doe<\/code>/);
  assert.match(html, /doe-test-only-password-long/);
  assert.ok(!html.includes('fda-test-only-password-long'), 'other agencies stay hidden');
});

test('an address on file for two workspaces shows both, with the password escaped', async t => {
  const f = await fixture(t);
  const html = await (await f.lookUp('both@hhs.example')).text();
  assert.match(html, /Your sign-ins/);
  assert.match(html, /hhs-test-only-&lt;password&gt;-\$&amp;/);
  assert.match(html, /fda-test-only-password-long/);
  assert.ok(!html.includes('doe-test-only-password-long'));
});

test('unknown, malformed and unserved addresses all get the same answer and no sign-in', async t => {
  const f = await fixture(t);
  const answers = [];
  for (const email of ['stranger@doe.example', 'not-an-email', '', 'gone@nasa.example']) {
    const response = await f.lookUp(email);
    const html = await response.text();
    assert.equal(response.status, 404);
    for (const { config } of accounts) assert.ok(!html.includes(config.password));
    answers.push(html.match(/<p class="error"[^>]*>(.*?)<\/p>/)[1]);
  }
  assert.equal(new Set(answers).size, 1);
});

test('a look-up needs this site\'s own unexpired form', async t => {
  const f = await fixture(t);
  assert.equal((await f.lookUp('reviewer@doe.example', { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await f.lookUp('reviewer@doe.example', { fields: { csrf: 'a'.repeat(64) } })).status, 403);
  const page = await f.form();
  assert.equal((await f.lookUp('reviewer@doe.example', { page })).status, 200);
  assert.equal((await f.lookUp('reviewer@doe.example', { page })).status, 403, 'a form works once');
  const stale = await f.form(); f.advance(11 * 60 * 1000);
  assert.equal((await f.lookUp('reviewer@doe.example', { page: stale })).status, 403);
});

test('look-ups are limited each minute', async t => {
  const f = await fixture(t, { attemptLimit: 2 });
  assert.equal((await f.lookUp('a@doe.example')).status, 404);
  assert.equal((await f.lookUp('b@doe.example')).status, 404);
  const limited = await f.lookUp('reviewer@doe.example');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.ok(!(await limited.text()).includes('doe-test-only-password-long'));
  f.advance(60000);
  assert.equal((await f.lookUp('reviewer@doe.example')).status, 200);
});

test('email lines name one agency and any number of addresses', () => {
  const agencies = [{ code: 'doi', abbreviation: 'DOI' }, { code: 'hhs-fda', abbreviation: 'HHS-FDA' }];
  const good = parseLines('agency,email\n# Interior\nDOI, First@doi.example; second@doi.example\n\nthird@fda.example\thhs-fda\n', agencies);
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.pairs, [{ agency: 'doi', email: 'first@doi.example' }, { agency: 'doi', email: 'second@doi.example' }, { agency: 'hhs-fda', email: 'third@fda.example' }]);
  const bad = parseLines('NASA, a@nasa.example\nDOI\nDOI, broken@\na@doi.example', agencies);
  assert.equal(bad.pairs.length, 0);
  assert.equal(bad.errors.length, 4);
  assert.equal(normalizeEmail(' A@B.gov '), 'a@b.gov');
  assert.equal(normalizeEmail('a@b'), null);
});
