const { randomUUID } = require('node:crypto');

const clone = value => structuredClone(value);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const escapePart = key => String(key).replace(/~/g, '~0').replace(/\//g, '~1');
const parts = pointer => pointer.split('/').slice(1).map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));

function get(doc, pointer) {
  let node = doc;
  for (const key of parts(pointer)) {
    if (!node || !Object.hasOwn(node, key)) throw new Error('Unknown field');
    node = node[key];
  }
  return node;
}

function set(doc, pointer, value) {
  const keys = parts(pointer);
  if (!keys.length || keys.some(k => ['__proto__', 'prototype', 'constructor'].includes(k))) throw new Error('Invalid field');
  const parent = keys.slice(0, -1).reduce((node, key) => node[key], doc);
  if (!parent || !Object.hasOwn(parent, keys.at(-1))) throw new Error('Unknown field');
  parent[keys.at(-1)] = clone(value);
}

function leaves(value, pointer = '') {
  if (value === null || typeof value !== 'object' || Object.keys(value).length === 0) return [{ path: pointer, value }];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, `${pointer}/${escapePart(key)}`));
}

function core(doc) { return doc.categorical_exclusions.core_exclusions; }
function title(doc, index) {
  const row = core(doc)[index];
  const detail = doc.categorical_exclusions.exclusion_details?.find(d => d.source_exclusion_id === row.source_exclusion_id);
  return detail?.display_title || detail?.header || row.citation || row.source_exclusion_id;
}

function rowContext(doc, pointer) {
  const keys = parts(pointer);
  if (keys[0] === 'categorical_exclusions' && /^\d+$/.test(keys[2] || '')) {
    return { table: keys[1], index: Number(keys[2]), row: doc.categorical_exclusions[keys[1]][keys[2]], tail: keys.slice(3), prefix: `/categorical_exclusions/${keys[1]}` };
  }
  if (keys[0] === 'adopted_categorical_exclusions' && /^\d+$/.test(keys[1] || '')) {
    return { table: keys[0], index: Number(keys[1]), row: doc[keys[0]][keys[1]], tail: keys.slice(2), prefix: '/adopted_categorical_exclusions' };
  }
  return null;
}

function fieldInfo(doc, pointer) {
  const value = get(doc, pointer);
  const ctx = rowContext(doc, pointer);
  let paths = [pointer], sharing = 'local', section = 'Dataset metadata';
  if (ctx) {
    section = ({ core_exclusions: 'CE content', exclusion_details: 'Titles & context', exclusion_conditions: 'Conditions & procedures', exclusion_extraordinary_circumstances: 'Extraordinary circumstances', adopted_categorical_exclusions: 'Adoption' })[ctx.table] || ctx.table;
    const groupId = ctx.table === 'exclusion_conditions' ? 'condition_id' : ctx.table === 'exclusion_extraordinary_circumstances' ? 'extraordinary_circumstance_id' : ctx.table === 'exclusion_details' && ['section_header', 'section_header_id'].includes(ctx.tail[0]) ? 'section_header_id' : null;
    if (groupId && ctx.row[groupId] && ctx.tail[0] !== 'source_exclusion_id') {
      const rows = doc.categorical_exclusions[ctx.table];
      paths = rows.flatMap((row, i) => row[groupId] === ctx.row[groupId] ? [`${ctx.prefix}/${i}/${ctx.tail.map(escapePart).join('/')}`] : []);
      // Never infer sharing from text equality; only explicit shared identities.
      paths = paths.filter(p => { try { get(doc, p); return true; } catch { return false; } });
      if (paths.length > 1) sharing = 'shared';
    }
    if (ctx.tail.length === 1 && ctx.tail[0] === 'source_exclusion_id') {
      sharing = 'identity';
      paths = [];
      for (const [table, rows] of Object.entries(doc.categorical_exclusions)) rows.forEach((row, i) => {
        if (row.source_exclusion_id === ctx.row.source_exclusion_id) paths.push(`/categorical_exclusions/${table}/${i}/source_exclusion_id`);
      });
      (doc.adopted_categorical_exclusions || []).forEach((row, i) => {
        if (row.source_exclusion_id === ctx.row.source_exclusion_id) paths.push(`/adopted_categorical_exclusions/${i}/source_exclusion_id`);
        if (row.adopted_from_agency_abbreviation === doc.agency.abbreviation && row.adopted_from_source_exclusion_id === ctx.row.source_exclusion_id) paths.push(`/adopted_categorical_exclusions/${i}/adopted_from_source_exclusion_id`);
      });
    }
  } else sharing = 'dataset';

  const ids = new Set(paths.map(p => rowContext(doc, p)?.row.source_exclusion_id).filter(Boolean));
  const affected = sharing === 'dataset' ? core(doc).map((_, i) => i) : core(doc).flatMap((row, i) => ids.has(row.source_exclusion_id) ? [i] : []);
  const textField = ctx?.tail.length === 1 && ((ctx.table === 'core_exclusions' && ctx.tail[0] === 'ce_core') || (ctx.table === 'adopted_categorical_exclusions' && ctx.tail[0] === 'adopted_text')) ? ctx.tail[0] : null;
  const sourceDeletions = textField ? clone(ctx.row[textField + '_annotations'] || []) : [];
  return { path: pointer, key: paths[0], paths, value, section, sharing, affected, sourceDeletions, context: ctx?.row.condition_id || ctx?.row.extraordinary_circumstance_id || ctx?.row.display_title || '', label: parts(pointer).at(-1), type: value === null ? 'null' : Array.isArray(value) || typeof value === 'object' ? 'json' : typeof value };
}

function fieldsFor(doc, index) {
  if (!Number.isInteger(index) || !core(doc)[index]) throw new Error('Unknown CE');
  const id = core(doc)[index].source_exclusion_id;
  const items = [];
  for (const [key, value] of Object.entries(doc)) {
    if (key === 'categorical_exclusions') {
      for (const [table, rows] of Object.entries(value)) rows.forEach((row, i) => {
        if (row.source_exclusion_id === id) items.push(...leaves(row, `/categorical_exclusions/${table}/${i}`));
      });
    } else if (key === 'adopted_categorical_exclusions') {
      value.forEach((row, i) => { if (row.source_exclusion_id === id) items.push(...leaves(row, `/${key}/${i}`)); });
    } else items.push(...leaves(value, `/${escapePart(key)}`));
  }
  const order = ['CE content', 'Titles & context', 'Conditions & procedures', 'Extraordinary circumstances', 'Adoption', 'Dataset metadata'];
  return items.map(item => fieldInfo(doc, item.path)).sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
}

function planEdit(doc, pointer, value, confirmed = false) {
  if (!leaves(doc).some(field => field.path === pointer)) throw new Error('Edit an existing field, not a table or object');
  const field = fieldInfo(doc, pointer);
  if (['shared', 'dataset', 'identity'].includes(field.sharing) && !confirmed) throw new Error('Confirm the shared or linked impact before saving');
  if (equal(field.value, value)) throw new Error('No change to save');
  const ctx = rowContext(doc, pointer);
  if (ctx && ['condition_id', 'extraordinary_circumstance_id', 'section_header_id'].includes(ctx.tail[0])) {
    const rows = doc.categorical_exclusions[ctx.table];
    if (rows.some(row => row[ctx.tail[0]] === value && row[ctx.tail[0]] !== field.value)) throw new Error('Renaming cannot merge two shared definitions. Use a distinct reviewed identifier.');
  }
  const candidate = clone(doc);
  const changes = field.paths.map(path => ({ path, before: clone(get(doc, path)), after: clone(value) }));
  for (const change of changes) set(candidate, change.path, value);
  return { candidate, field, changes };
}

function makeState(source, evidence) {
  return { version: 1, revision: 0, original: clone(source), draft: clone(source), evidence, comments: [], history: [], reviewed: [], updatedAt: null };
}

function commitEdit(state, plan, author) {
  const comments = plan.additionKey ? state.comments.map(c => c.key === plan.additionKey ? { ...c, key: plan.field.key, path: plan.field.path, addedFrom: plan.additionKey } : c) : state.comments;
  return { ...state, comments, draft: plan.candidate, revision: state.revision + 1, updatedAt: new Date().toISOString(), history: [...state.history, { id: randomUUID(), author, at: new Date().toISOString(), field: plan.field.key, label: plan.field.label, affected: plan.field.affected, changes: plan.changes, ...(plan.additionKey ? { additionKey: plan.additionKey } : {}), undone: false }] };
}

function undoPlan(state) {
  const entry = state.history.findLast(row => !row.undone);
  if (!entry) throw new Error('No edit to undo');
  const candidate = clone(state.draft);
  for (const change of [...entry.changes].reverse()) {
    if (!equal(get(candidate, change.path), change.after)) throw new Error('This edit conflicts with later changes');
    if (change.op === 'add') {
      const keys = parts(change.path);
      const parent = keys.slice(0, -1).reduce((node, key) => node[key], candidate);
      if (Array.isArray(parent)) {
        if (Number(keys.at(-1)) !== parent.length - 1) throw new Error('Cannot remove an insertion with later rows');
        parent.pop();
      } else delete parent[keys.at(-1)];
    } else set(candidate, change.path, change.before);
  }
  const comments = state.comments.map(comment => {
    if (!entry.additionKey) return comment;
    if (comment.key === entry.field) return { ...comment, key: entry.additionKey, path: entry.additionKey };
    // Keep comments on other removed row fields in activity/export, never on a later
    // unrelated insertion that happens to reuse the same array index.
    const removed = entry.changes.some(c => c.op === 'add' && (comment.path === c.path || comment.path.startsWith(c.path + '/')));
    return removed ? { ...comment, key: `removed:${entry.id}:${comment.key}` } : comment;
  });
  return { candidate, entry, comments };
}

function records(state) {
  return core(state.draft).map((row, i) => ({ index: i, id: row.source_exclusion_id, citation: row.citation, title: title(state.draft, i), status: row.status || 'active', adopted: !!row.adopted, reviewed: state.reviewed.includes(i), changed: state.history.some(h => !h.undone && h.affected.includes(i)), comments: state.comments.filter(c => c.affected.includes(i) && !c.resolved).length }));
}

module.exports = { clone, equal, get, set, leaves, core, title, fieldInfo, fieldsFor, planEdit, makeState, commitEdit, undoPlan, records };
