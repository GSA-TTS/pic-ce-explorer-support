const test = require('node:test');
const assert = require('node:assert/strict');
const { configuration, credentialsMatch, databaseOptions, loadAgencies } = require('../hosting.cjs');
const { PostgresStore } = require('../store.cjs');

const agencies = [
  { code: 'doe', abbreviation: 'DOE', name: 'Department of Energy', source: { upstream: 'doe.json' }, workspace: 'doe-pilot-v1' },
  { code: 'epa', abbreviation: 'EPA', name: 'Environmental Protection Agency', source: { file: 'epa.json' }, workspace: 'epa-pilot-v1' },
];
const strong = 'test-only-password-long-enough';

test('hosted review fails closed without a strong agency password or HTTPS origin', () => {
  assert.throws(() => configuration({ VCAP_APPLICATION: '{}' }, agencies), /REVIEW_PASSWORD_<AGENCY>/);
  assert.throws(() => configuration({ REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: 'x'.repeat(19) }, agencies), /REVIEW_PASSWORD_<AGENCY>/);
  assert.throws(() => configuration({ REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: strong, REVIEW_PUBLIC_ORIGIN: 'http://review.example' }, agencies), /HTTPS/);
  assert.equal(configuration({}, agencies).bind, '127.0.0.1');
  assert.deepEqual(configuration({ REVIEW_AGENCIES: ' DOE ' }, agencies).agencies.map(a => a.code), ['doe']);
  assert.throws(() => configuration({ REVIEW_AGENCIES: 'doe,nope' }, agencies), /Unknown agency in REVIEW_AGENCIES: nope/);
  assert.equal(configuration({ REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: strong }, agencies).bind, '0.0.0.0');
});

test('each agency has its own credentials; an agency without a password is not served when hosted', () => {
  const config = configuration({ REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: strong, REVIEW_PASSWORD_EPA: 'another-test-password-here', REVIEW_USERNAME_EPA: 'epa-reviewers' }, agencies);
  const [doe, epa] = config.agencies;
  assert.equal(credentialsMatch('doe', strong, doe), true);
  assert.equal(credentialsMatch('epa-reviewers', 'another-test-password-here', epa), true);
  for (const [name, password] of [[undefined, undefined], ['doe', 'wrong'], ['epa-reviewers', strong], ['doe', 'another-test-password-here']]) {
    assert.equal(credentialsMatch(name, password, doe) && credentialsMatch(name, password, epa), false);
  }
  assert.equal(credentialsMatch('doe', strong, epa), false, "DOE's password does not open EPA");
  const onlyDoe = configuration({ REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: strong }, agencies);
  assert.deepEqual(onlyDoe.agencies.map(a => a.enabled), [true, false]);
  assert.deepEqual(configuration({}, agencies).agencies.map(a => a.enabled), [true, true], 'local mode serves every agency without sign-in');
});

test('hosted review refuses two agencies with the same sign-in username', () => {
  const env = { REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: strong, REVIEW_PASSWORD_EPA: 'another-test-password-here', REVIEW_USERNAME_EPA: ' DOE ' };
  assert.throws(() => configuration(env, agencies), /share the sign-in username: doe/);
});

test('legacy origins redirect to one agency and must name a known agency', () => {
  const config = configuration({ REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: strong, REVIEW_LEGACY_ORIGINS: 'https://doe-content-review.app.cloud.gov=doe' }, agencies);
  assert.deepEqual(config.legacy, { 'doe-content-review.app.cloud.gov': 'doe' });
  assert.equal(config.origin, 'https://ce-content-review.app.cloud.gov');
  assert.throws(() => configuration({ REVIEW_HOSTED: 'true', REVIEW_PASSWORD_DOE: strong, REVIEW_LEGACY_ORIGINS: 'https://old.example=nasa' }, agencies), /Unknown agency/);
});

test('the agency registry is well formed', () => {
  const registry = loadAgencies();
  assert.deepEqual(registry.slice(0, 4).map(a => a.code), ['doe', 'epa', 'doi', 'usda']);
  assert.equal(new Set(registry.map(a => a.code)).size, registry.length, 'each agency has its own address');
  assert.ok(registry.every(a => /^[a-z0-9-]+$/.test(a.code) && a.abbreviation === a.code.toUpperCase()));
  assert.equal(new Set(registry.map(a => a.workspace)).size, registry.length, 'each agency saves to its own workspace');
  assert.equal(registry.find(a => a.code === 'doe').workspace, 'doe-reviewed-20261026-v12', 'DOE keeps the workspace its hosted feedback is saved in');
});

test('PostgreSQL binding is explicitly selected and TLS verification cannot be disabled by URI', () => {
  assert.throws(() => databaseOptions({}), /binding/);
  const options = databaseOptions({ VCAP_SERVICES: JSON.stringify({ 'aws-rds': [{ name: 'ce-explorer-db', credentials: { uri: 'postgres://reviewer:example@db.example:5432/catalog?sslmode=disable' } }] }) });
  assert.equal(options.database, 'catalog');
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.connectionString, undefined);
});

test('review storage uses only its own table and rejects a lost-update conflict', async () => {
  const calls = [];
  const pool = { query: async (sql, values) => { calls.push({sql,values}); return { rows: [{state:{revision:3}}], rowCount:0 }; } };
  const store = new PostgresStore(pool, 'test-workspace');
  assert.deepEqual(await store.initialize({revision:0}), {revision:3});
  await assert.rejects(store.save({revision:4}, 3), error => error.status === 409);
  assert.ok(calls.every(c => c.sql.includes('public.doe_content_reviews')));
  assert.match(calls[1].sql, /ON CONFLICT \(review_id\) DO NOTHING/);
  assert.match(calls.at(-1).sql, /AND revision=\$4/);
  assert.deepEqual(calls.at(-1).values, ['test-workspace',4,'{"revision":4}',3]);
});

test('real PostgreSQL preserves state across reconnects and enforces cross-process revisions', { skip: !process.env.REVIEW_TEST_DATABASE_URL }, async () => {
  const { Pool } = require('pg');
  const id = `automated-test-${require('node:crypto').randomUUID()}`;
  const first = new PostgresStore(new Pool({connectionString:process.env.REVIEW_TEST_DATABASE_URL}), id);
  const second = new PostgresStore(new Pool({connectionString:process.env.REVIEW_TEST_DATABASE_URL}), id);
  try {
    await first.initialize({revision:0,comments:[]});
    await first.save({revision:1,comments:['Preserved']},0);
    assert.deepEqual(await second.initialize({revision:0,comments:[]}), {revision:1,comments:['Preserved']});
    const outcomes = await Promise.allSettled([first.save({revision:2,comments:['Winner A']},1),second.save({revision:2,comments:['Winner B']},1)]);
    assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(outcomes.find(r=>r.status==='rejected').reason.status,409);
    assert.equal((await second.read()).revision,2);
  } finally {
    await first.pool.query('DELETE FROM public.doe_content_reviews WHERE review_id=$1',[id]);
    await first.close(); await second.close();
  }
});
