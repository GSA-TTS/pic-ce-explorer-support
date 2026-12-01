const { randomUUID } = require('node:crypto');
const m = require('./model.cjs');

const kinds = {
  title: { label: 'Title', table: 'exclusion_details', key: 'display_title' },
  header: { label: 'Fallback header', table: 'exclusion_details', key: 'header' },
  section: { label: 'Section heading', table: 'exclusion_details', key: 'section_header' },
  introduction: { label: 'Introduction', table: 'exclusion_details', key: 'intro_text' },
  condition: { label: 'Application condition', table: 'exclusion_conditions', key: 'condition_text', requirement: 'application_condition' },
  procedure: { label: 'Application procedure', table: 'exclusion_conditions', key: 'condition_text', requirement: 'application_procedure' },
  documentation: { label: 'Documentation requirement', table: 'exclusion_conditions', key: 'condition_text', requirement: 'documentation_requirement' },
  guidance: { label: 'Interpretive guidance', table: 'exclusion_conditions', key: 'condition_text', requirement: 'interpretive_guidance' },
  circumstance: { label: 'Extraordinary circumstance', table: 'exclusion_extraordinary_circumstances', key: 'circumstance_text' },
  adoption_notes: { label: 'Adoption notes', table: 'adopted_categorical_exclusions', key: 'notes' },
  adoption_locator: { label: 'Adopted subsection', table: 'adopted_categorical_exclusions', key: 'adopted_from_locator' },
  adoption_citation: { label: 'Originating CE citation', table: 'adopted_categorical_exclusions', key: 'adopted_from_citation' },
  adoption_agency: { label: 'Originating agency name', table: 'adopted_categorical_exclusions', key: 'adopted_from_agency' },
  adoption_version: { label: 'Origin version', table: 'adopted_categorical_exclusions', key: 'adopted_from_version' },
  adoption_authority: { label: 'Adoption authority citation', table: 'adopted_categorical_exclusions', key: 'adoption_authority_citation' }
};
const rowsFor = (doc, table) => table === 'adopted_categorical_exclusions' ? doc[table] || [] : doc.categorical_exclusions[table] || [];
const prefixFor = table => table === 'adopted_categorical_exclusions' ? `/${table}` : `/categorical_exclusions/${table}`;
const repeating = kind => ['exclusion_conditions', 'exclusion_extraordinary_circumstances'].includes(kind.table);

function describe(doc, index, kindName, scope = 'ce') {
  const ce = m.core(doc)[index], kind = Object.hasOwn(kinds, kindName) ? kinds[kindName] : null;
  if (!Number.isInteger(index) || !ce || !kind) throw new Error('Unknown CE or text addition');
  if (!['ce', 'active'].includes(scope) || scope !== 'ce' && (!repeating(kind) || ce.status === 'deprecated')) throw new Error('Invalid addition scope');
  const rows = rowsFor(doc, kind.table);
  const rowIndex = rows.findIndex(r => r.source_exclusion_id === ce.source_exclusion_id);
  if (kind.table === 'adopted_categorical_exclusions' && (!ce.adopted || rowIndex < 0)) throw new Error('This CE has no adoption to annotate');
  if (!repeating(kind) && rowIndex >= 0 && Object.hasOwn(rows[rowIndex], kind.key)) throw new Error('This field already exists; edit it instead');
  const affected = scope === 'active' ? m.core(doc).flatMap((c, i) => c.status !== 'deprecated' ? [i] : []) : [index];
  const key = scope === 'active' ? `add:active:${kindName}` : `add:${index}:${kindName}:ce`;
  return { path: key, key, value: '', type: 'string', label: kind.label, section: repeating(kind) ? 'Conditions & circumstances' : 'Missing text', sharing: affected.length > 1 ? 'shared' : 'local', affected, paths: [], addition: { index, kind: kindName, scope }, repeatable: repeating(kind), original: undefined, comments: [], changed: false };
}

function list(doc, index) {
  return Object.keys(kinds).flatMap(kind => ['ce', 'active'].flatMap(scope => { try { return [describe(doc, index, kind, scope)]; } catch { return []; } }));
}

function plan(doc, request, value, confirmed = false) {
  const field = describe(doc, request.index, request.kind, request.scope);
  if (typeof value !== 'string' || !value.trim() || value.length > 100000) throw new Error('Enter text (up to 100,000 characters)');
  if (field.affected.length > 1 && !confirmed) throw new Error('Confirm the shared impact before saving');
  const kind = kinds[request.kind], candidate = m.clone(doc), changes = [];
  const prefix = prefixFor(kind.table);
  let rows = rowsFor(candidate, kind.table);
  if (!Object.hasOwn(candidate.categorical_exclusions, kind.table) && kind.table !== 'adopted_categorical_exclusions') {
    rows = [];
    candidate.categorical_exclusions[kind.table] = rows;
    changes.push({ op: 'add', path: prefix, after: [] });
  }
  // These are qualifier identities, never CE identifiers. Equal text does not imply sharing.
  const sharedId = `review-${randomUUID()}`;
  let firstPath;
  for (const index of field.affected) {
    const id = m.core(candidate)[index].source_exclusion_id;
    const rowIndex = rows.findIndex(r => r.source_exclusion_id === id);
    let pointer;
    if (repeating(kind) || rowIndex < 0) {
      const row = { source_exclusion_id: id, [kind.key]: value };
      if (kind.requirement) row.requirement_type = kind.requirement;
      if (repeating(kind)) row[kind.table === 'exclusion_conditions' ? 'condition_id' : 'extraordinary_circumstance_id'] = sharedId;
      pointer = `${prefix}/${rows.length}`;
      rows.push(row);
      changes.push({ op: 'add', path: pointer, after: m.clone(row) });
      pointer += `/${kind.key}`;
    } else {
      pointer = `${prefix}/${rowIndex}/${kind.key}`;
      rows[rowIndex][kind.key] = value;
      changes.push({ op: 'add', path: pointer, after: value });
    }
    firstPath ||= pointer;
  }
  // Preserve the virtual field key in history so comments on missing text survive insertion/undo.
  return { candidate, changes, field: m.fieldInfo(candidate, firstPath), additionKey: field.key };
}

module.exports = { describe, list, plan };
