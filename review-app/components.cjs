// A department's review file holds its own CEs and its components' CEs together.
// Each has its own published file in ce-data/agencies (DOC, DOC-NOAA, DOC-NTIA).
// This turns the edited department file back into those separate files.
const fs = require('node:fs');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const m = require('./model.cjs');

const TABLES = ['core_exclusions', 'exclusion_details', 'exclusion_conditions', 'exclusion_extraordinary_circumstances'];
const ADOPTED = 'adopted_categorical_exclusions';
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])])) : value;
// Same layout as the files in ce-data, so an export can be compared with its source line by line.
const fileText = doc => JSON.stringify(sorted(doc), null, 2) + '\n';
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const details = doc => new Map((doc.categorical_exclusions.exclusion_details || []).map(row => [row.source_exclusion_id, row]));

function readPublished(agency, root) {
  if (!agency.source.file?.startsWith('review-app/agencies/')) return [];
  const folder = path.join(root, 'ce-data/agencies');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder)
    .filter(code => (code === agency.abbreviation || code.startsWith(agency.abbreviation + '-')) && fs.existsSync(path.join(folder, code, 'source.json')))
    .sort().map(code => ({ code, doc: JSON.parse(fs.readFileSync(path.join(folder, code, 'source.json'), 'utf8')) }));
}

// The department file puts the component's name before each section heading, or
// uses the name alone where the component's file has no heading. Take it off again.
function restoreHeading(row, before, published) {
  if (!before || !published) return row;
  const next = { ...row }, heading = before.section_header, own = published.section_header;
  if (heading === own) return next;
  const name = own === undefined ? heading : heading.endsWith(`: ${own}`) ? heading.slice(0, -own.length - 2) : null;
  if (name === null) return next;
  if (row.section_header === heading || row.section_header === name) own === undefined ? delete next.section_header : next.section_header = own;
  else if (row.section_header?.startsWith(`${name}: `)) next.section_header = row.section_header.slice(name.length + 2);
  if (row.section_header_id === before.section_header_id) {
    if (published.section_header_id !== undefined) next.section_header_id = published.section_header_id;
    else if (next.section_header === undefined) delete next.section_header_id;
  }
  return next;
}

function splitOne(component, { draft, original }, agency) {
  const { doc } = component, next = m.clone(doc);
  const owned = new Set(m.core(doc).map(row => row.source_exclusion_id));
  // CEs are never added, removed or reordered in a review, so position finds each
  // one even if a reviewer corrected its identifier.
  const originalId = new Map(m.core(draft).map((row, i) => [row.source_exclusion_id, m.core(original)[i].source_exclusion_id]));
  const mine = row => owned.has(originalId.get(row.source_exclusion_id));
  const before = details(original), published = details(doc);
  for (const table of TABLES) {
    let rows = (draft.categorical_exclusions[table] || []).filter(mine);
    if (table === 'exclusion_details') rows = rows.map(row => { const id = originalId.get(row.source_exclusion_id); return restoreHeading(row, before.get(id), published.get(id)); });
    if (rows.length || doc.categorical_exclusions[table]) next.categorical_exclusions[table] = m.clone(rows);
  }
  const adopted = (draft[ADOPTED] || []).filter(mine);
  if (adopted.length || doc[ADOPTED]) next[ADOPTED] = m.clone(adopted);
  // Source documents are shared by position; take the reviewed version of each.
  if (doc.references) next.references = doc.references.map(ref => {
    const i = (original.references || []).findIndex(other => same(other, ref));
    return m.clone(i < 0 ? ref : draft.references[i]);
  });
  // Edits to the department's own name, catalog and dates belong in its own file.
  if (component.code === agency.abbreviation) for (const part of ['agency', 'catalog', 'published']) {
    for (const key of Object.keys(draft[part] || {})) if (!same(draft[part][key], original[part]?.[key])) next[part][key] = m.clone(draft[part][key]);
  }
  return next;
}

// Offer separate files only if splitting the unedited review gives back exactly the
// published files. Otherwise the two have drifted apart and a split could lose text.
// A component with no CEs in the department's review is reviewed only on its own (DOC-EDA).
function forReview(all, state, agency) {
  const reviewed = new Set(m.core(state.original).map(row => row.source_exclusion_id));
  const published = all.filter(c => m.core(c.doc).some(row => reviewed.has(row.source_exclusion_id)));
  if (published.length < 2) return [];
  const total = published.reduce((n, c) => n + m.core(c.doc).length, 0);
  const untouched = { draft: state.original, original: state.original };
  const exact = total === m.core(state.original).length && published.every(c => same(splitOne(c, untouched, agency), c.doc));
  return exact ? published : [];
}

// A plain ZIP: files are stored uncompressed, which every unzip tool reads.
function zip(files) {
  const parts = [], directory = [];
  let offset = 0;
  for (const { name, text } of files) {
    const title = Buffer.from(name), body = Buffer.from(text), shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0); shared.writeUInt16LE(0x0800, 2); // version 2.0, UTF-8 names
    shared.writeUInt16LE(0x21, 8); // fixed date, 1980-01-01
    shared.writeUInt32LE(crc32(body), 10); shared.writeUInt32LE(body.length, 14); shared.writeUInt32LE(body.length, 18);
    shared.writeUInt16LE(title.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, title, body]);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, tail, title]));
    parts.push(local); offset += local.length;
  }
  const index = Buffer.concat(directory), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, index, end]);
}

module.exports = { readPublished, forReview, splitOne, fileText, zip };
