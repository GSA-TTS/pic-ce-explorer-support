const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const model = require('./model.cjs');
const additions = require('./additions.cjs');
const components = require('./components.cjs');

const ROOT = __dirname;
const hash = value => createHash('sha256').update(value).digest('hex');
function fail(message, status = 400, extra = {}) { return Object.assign(new Error(message), { status, ...extra }); }
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}
function sendFile(res, file, type) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file).pipe(res);
}
async function readBody(req) {
  if (!String(req.headers['content-type']).startsWith('application/json')) throw fail('JSON required', 415);
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 5 * 1024 * 1024) throw fail('Request too large', 413); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks)); } catch { throw fail('Invalid JSON'); }
}

// One agency's review: its source snapshot, saved draft, comments and API.
// Everything is scoped to `agency`; routes arrive with the /<code> prefix removed.
function createWorkspace({ agency, upstream, store, site, hosted, token, upstreamCommit, ownWorkspaces = new Set() }) {
  const sourceRoot = path.resolve(ROOT, process.env.REVIEW_SOURCE_ROOT || '..');
  const sourcePath = agency.source.upstream ? path.join(upstream, agency.source.upstream) : path.resolve(sourceRoot, agency.source.file);
  const published = components.readPublished(agency, sourceRoot);
  const sourceBytes = fs.readFileSync(sourcePath);
  const base = `/${agency.code}`;
  let state, projection, parts = [];

  const project = doc => site.project(doc, agency.abbreviation);
  async function persist(next) {
    await store.save(next, state.revision);
    state = next;
  }
  async function refresh() {
    if (!hosted) return;
    const saved = await store.read();
    if (saved.revision !== state.revision) {
      const result = await project(saved.draft);
      if (!result.ok) throw fail('Stored review failed validation', 503);
      state = saved; projection = result;
    }
  }
  function revision(body) { if (body.revision !== state.revision) throw fail('A newer review was saved. Refresh before trying again.', 409); }
  function author(body) { const name = String(body.author || '').trim(); if (!name || name.length > 120) throw fail('Enter a reviewer name (up to 120 characters)'); return name; }

  // Components whose separate files can be exported, with how many of their CEs were edited.
  function componentList(records) {
    const edited = new Set(records.filter(r => r.changed).map(r => model.core(state.original)[r.index].source_exclusion_id));
    return parts.map(({ code, doc }) => ({ code, name: doc.agency.name, records: model.core(doc).length, edited: model.core(doc).filter(r => edited.has(r.source_exclusion_id)).length, ownWorkspace: code !== agency.abbreviation && ownWorkspaces.has(code) }));
  }
  function download(res, name, type, body) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  }

  function summary() {
    const records = model.records(state);
    const templateSha256 = hash(fs.readFileSync(site.templatePath));
    return { agency: { code: agency.code, abbreviation: agency.abbreviation, name: agency.name, heading: agency.heading }, hosted, revision: state.revision, updatedAt: state.updatedAt, records, components: componentList(records), comments: state.comments, history: state.history.map(({ changes, ...entry }) => ({ ...entry, changedFields: changes.length })), evidence: state.evidence, renderer: { upstreamCommit, templateSha256 }, token, upstreamChanged: state.evidence.sourceSha256 !== hash(sourceBytes), templateSha256, validation: { ok: true, warnings: projection.warnings || [] } };
  }

  async function mutation(url, body) {
    revision(body);
    const reviewer = author(body);
    if (url === '/api/field' || url === '/api/add') {
      const plan = url === '/api/add' ? additions.plan(state.draft, body.addition || {}, body.value, body.confirmed === true) : model.planEdit(state.draft, body.path, body.value, body.confirmed === true);
      const result = await project(plan.candidate);
      if (!result.ok) {
        const annotationError = result.errors?.some(error => error.code === 'text_annotation');
        throw fail(annotationError ? 'This edit invalidates a source deletion mark. Keep the marked words and their position unchanged, or coordinate a corrected annotation. The draft was not changed.' : 'This edit would break the source contract. The draft was not changed.', 422, { errors: result.errors });
      }
      const next = model.commitEdit(state, plan, reviewer);
      await persist(next); projection = result;
    } else if (url === '/api/comment') {
      const field = body.addition ? additions.describe(state.draft, body.addition.index, body.addition.kind, body.addition.scope) : model.fieldInfo(state.draft, body.path);
      const text = String(body.text || '').trim();
      if (!text || text.length > 12000) throw fail('Enter a comment (up to 12,000 characters)');
      await persist({ ...state, revision: state.revision + 1, comments: [...state.comments, { id: randomUUID(), key: field.key, path: field.path, label: field.label, affected: field.affected, valueAtComment: model.clone(field.value), text, author: reviewer, at: new Date().toISOString(), resolved: false }] });
    } else if (url === '/api/resolve') {
      if (!state.comments.some(c => c.id === body.id)) throw fail('Comment not found', 404);
      await persist({ ...state, revision: state.revision + 1, comments: state.comments.map(c => c.id === body.id ? { ...c, resolved: body.resolved === true, resolvedBy: reviewer } : c) });
    } else if (url === '/api/reviewed') {
      if (!model.core(state.draft)[body.index]) throw fail('Unknown CE');
      const reviewed = new Set(state.reviewed); body.reviewed ? reviewed.add(body.index) : reviewed.delete(body.index);
      await persist({ ...state, revision: state.revision + 1, reviewed: [...reviewed] });
    } else if (url === '/api/undo') {
      const plan = model.undoPlan(state);
      const result = await project(plan.candidate);
      if (!result.ok) throw fail('Undo would violate the source contract', 422, { errors: result.errors });
      await persist({ ...state, draft: plan.candidate, comments: plan.comments, revision: state.revision + 1, history: state.history.map(h => h.id === plan.entry.id ? { ...h, undone: true, undoneBy: reviewer } : h) });
      projection = result;
    } else throw fail('Unknown action', 404);
  }

  // `url` is relative to this agency (e.g. /api/session); `origin` is the page origin.
  async function handle(req, res, url, origin) {
    if (req.method === 'POST' || url.pathname.startsWith('/api/')) await refresh();
    if (req.method === 'POST') {
      if (req.headers['x-review-token'] !== token || req.headers.origin && req.headers.origin !== origin) throw fail('Invalid review session', 403);
      const body = await readBody(req);
      await mutation(url.pathname, body); return json(res, 200, summary());
    }
    if (req.method !== 'GET') throw fail('Method not allowed', 405);
    if (url.pathname === '/api/session') return json(res, 200, summary());
    if (url.pathname === '/api/fields') {
      const index = Number(url.searchParams.get('ce'));
      const fields = model.fieldsFor(state.draft, index);
      const withComments = field => state.comments.filter(c => c.key === field.key);
      return json(res, 200, { revision: state.revision, additions: additions.list(state.draft, index).map(field => ({ ...field, comments: withComments(field) })), fields: fields.map(field => {
        let original; try { original = model.get(state.original, field.path); } catch {}
        return { ...field, original, comments: withComments(field), changed: !model.equal(field.value, original) };
      }) });
    }
    if (url.pathname === '/api/preview') {
      const index = Number(url.searchParams.get('ce'));
      const ce = model.core(state.draft)[index];
      const card = ce && projection.cards.find(c => c.source_exclusion_id === ce.source_exclusion_id);
      if (!card) throw fail('Unknown CE', 404);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; frame-ancestors 'self'" });
      return res.end(await site.render(card, url.searchParams.get('review') === '1' ? { source: state.draft, index } : undefined, base));
    }
    if (url.pathname === '/api/export/source') {
      // The edited CE file. ?component=DOC-NOAA gives one component's file, ?component=all every one in a ZIP.
      const wanted = url.searchParams.get('component');
      const fileName = code => `${code.toLowerCase()}-reviewed-draft.json`;
      if (!wanted) return download(res, fileName(agency.code), 'application/json; charset=utf-8', components.fileText(state.draft));
      const chosen = wanted === 'all' ? parts : parts.filter(p => p.code === wanted);
      if (!chosen.length) throw fail('No separate file for that component', 404);
      const files = chosen.map(p => ({ name: fileName(p.code), text: components.fileText(components.splitOne(p, state, agency)) }));
      if (wanted === 'all') return download(res, `${agency.code}-reviewed-drafts.zip`, 'application/zip', components.zip(files));
      return download(res, files[0].name, 'application/json; charset=utf-8', files[0].text);
    }
    if (url.pathname === '/api/export/review') {
      res.setHeader('Content-Disposition', `attachment; filename="${agency.code}-review-feedback.json"`);
      return json(res, 200, { ...state, renderer: summary().renderer, note: 'Draft and reviewer feedback only. Not agency attestation, CEQ issuance or publishing approval.' });
    }
    if (url.pathname === '/api/source') return json(res, 200, state.draft);
    const web = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript'], '/content-fields.js': ['content-fields.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
    if (web[url.pathname]) {
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
      return sendFile(res, path.join(ROOT, 'web', web[url.pathname][0]), web[url.pathname][1]);
    }
    if (url.pathname.startsWith('/site/assets/')) {
      const file = path.resolve(upstream, '_site', decodeURIComponent(url.pathname.slice('/site/'.length)));
      const root = path.join(upstream, '_site/assets') + path.sep;
      if (!file.startsWith(root)) throw fail('Invalid asset', 403);
      return sendFile(res, file, ({ '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
    }
    throw fail('Not found', 404);
  }

  async function start() {
    state = await store.initialize(model.makeState(JSON.parse(sourceBytes), { sourcePath, sourceSha256: hash(sourceBytes), upstreamCommit, templateSha256: hash(fs.readFileSync(site.templatePath)), createdAt: new Date().toISOString() }));
    projection = await project(state.draft);
    if (!projection.ok) throw new Error(`${agency.abbreviation}: saved draft failed validation: ` + JSON.stringify(projection.errors));
    parts = components.forReview(published, state, agency);
    if (published.length > 1 && !parts.length) console.warn(`${agency.abbreviation}: the review no longer matches the component files, so only the combined file can be exported`);
  }

  return { agency, base, sourcePath, start, handle, read: () => store.read(), close: () => store.close() };
}

module.exports = { createWorkspace, fail, json };
