const fs = require('node:fs');
const path = require('node:path');
const { createHash, timingSafeEqual } = require('node:crypto');

const DEFAULT_ORIGIN = 'https://ce-content-review.app.cloud.gov';

function loadAgencies(file = path.join(__dirname, 'agencies.json')) {
  const agencies = JSON.parse(fs.readFileSync(file, 'utf8'));
  const codes = new Set();
  for (const agency of agencies) {
    if (!/^[a-z][a-z0-9-]{1,19}$/.test(agency.code) || codes.has(agency.code)) throw new Error(`Invalid or repeated agency code: ${agency.code}`);
    if (!/^[A-Z][A-Z0-9-]*$/.test(agency.abbreviation)) throw new Error(`Invalid agency abbreviation: ${agency.abbreviation}`);
    if (!agency.source?.upstream === !agency.source?.file) throw new Error(`${agency.code}: give exactly one of source.upstream or source.file`);
    codes.add(agency.code);
  }
  return agencies;
}

// Credentials come from REVIEW_USERNAME_<ABBR> (default: the agency code) and
// REVIEW_PASSWORD_<ABBR>. A hosted agency without a strong password is not served.
function envKey(agency) { return agency.abbreviation.replace(/-/g, '_'); }

function originOf(value) {
  const origin = new URL(value);
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) throw new Error('Hosted review requires an HTTPS origin');
  return origin;
}

function configuration(env = process.env, agencies = loadAgencies()) {
  const hosted = env.REVIEW_HOSTED === 'true' || !!env.VCAP_APPLICATION;
  // REVIEW_AGENCIES limits the app to some agencies, e.g. "doe,epa". Each one is checked at startup, so fewer start faster.
  const only = (env.REVIEW_AGENCIES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  for (const code of only) if (!agencies.some(a => a.code === code)) throw new Error(`Unknown agency in REVIEW_AGENCIES: ${code}`);
  if (only.length) agencies = agencies.filter(a => only.includes(a.code));
  const withCredentials = agencies.map(agency => {
    const password = env[`REVIEW_PASSWORD_${envKey(agency)}`] || '';
    return { ...agency, username: env[`REVIEW_USERNAME_${envKey(agency)}`] || agency.code, password, enabled: !hosted || password.length >= 20 };
  });
  let origin, legacy = {};
  if (hosted) {
    origin = originOf(env.REVIEW_PUBLIC_ORIGIN || DEFAULT_ORIGIN);
    // REVIEW_LEGACY_ORIGINS maps an old host to an agency, e.g. "https://doe-content-review.app.cloud.gov=doe".
    for (const entry of (env.REVIEW_LEGACY_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)) {
      const [from, code] = entry.split('=');
      if (!agencies.some(a => a.code === code)) throw new Error(`Unknown agency in REVIEW_LEGACY_ORIGINS: ${code}`);
      legacy[originOf(from).host] = code;
    }
    // The username alone decides which agency a sign-in opens, so each must be unique.
    const names = withCredentials.filter(a => a.enabled).map(a => signInName(a.username));
    const repeated = names.find((name, i) => names.indexOf(name) !== i);
    if (repeated) throw new Error(`Two agencies share the sign-in username: ${repeated}`);
    if (!withCredentials.some(a => a.enabled)) throw new Error('Hosted review requires REVIEW_PASSWORD_<AGENCY> (at least 20 characters) for at least one agency');
  }
  return { hosted, origin: origin?.origin, host: origin?.host, legacy, agencies: withCredentials, bind: hosted ? '0.0.0.0' : '127.0.0.1' };
}

// Usernames ignore case and surrounding spaces; passwords are exact.
function signInName(username) { return String(username ?? '').trim().toLowerCase(); }

function credentialsMatch(username, password, agency) {
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(JSON.stringify([signInName(username), password])), digest(JSON.stringify([signInName(agency.username), agency.password])));
}

function databaseOptions(env = process.env) {
  const services = JSON.parse(env.VCAP_SERVICES || '{}');
  const binding = Object.values(services).flat().find(s => s.name === (env.REVIEW_DB_SERVICE || 'ce-explorer-db'));
  const creds = binding?.credentials;
  if (!creds) throw new Error('Review database binding is required');
  const uri = creds.uri || creds.url;
  let options;
  if (uri) {
    const parsed = new URL(uri);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('Expected a PostgreSQL binding');
    options = { host: parsed.hostname, port: Number(parsed.port || 5432), user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password), database: decodeURIComponent(parsed.pathname.slice(1)) };
  } else options = { host: creds.host || creds.hostname, port: Number(creds.port || 5432), user: creds.username || creds.user, password: creds.password, database: creds.db_name || creds.name || creds.database };
  if (!options.host || !options.database || !options.user || !options.password) throw new Error('Incomplete PostgreSQL binding');
  return { ...options, max: 3, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000, ssl: { rejectUnauthorized: true, ...(env.REVIEW_DB_CA_FILE ? { ca: fs.readFileSync(env.REVIEW_DB_CA_FILE, 'utf8') } : {}) } };
}

module.exports = { configuration, credentialsMatch, databaseOptions, loadAgencies };
