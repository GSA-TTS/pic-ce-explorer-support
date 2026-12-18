const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../model.cjs');
const additions = require('../additions.cjs');
const c = require('../components.cjs');
const { loadAgencies } = require('../hosting.cjs');

const root = path.resolve(__dirname, '../..');
const departments = loadAgencies().filter(a => a.source.file?.startsWith('review-app/agencies/'));
const open = abbreviation => {
  const agency = departments.find(a => a.abbreviation === abbreviation);
  const original = JSON.parse(fs.readFileSync(path.join(root, agency.source.file)));
  const state = { original, draft: m.clone(original) };
  return { agency, state, parts: c.forReview(c.readPublished(agency, root), state, agency) };
};
const split = ({ agency, state, parts }, code) => c.splitOne(parts.find(p => p.code === code), state, agency);
const published = code => JSON.parse(fs.readFileSync(path.join(root, 'ce-data/agencies', code, 'source.json')));

test('an unedited department review exports each component file byte for byte', () => {
  assert.ok(departments.length >= 9);
  for (const { abbreviation } of departments) {
    const review = open(abbreviation);
    assert.ok(review.parts.length >= 2, `${abbreviation} can be split`);
    for (const { code } of review.parts) assert.equal(c.fileText(split(review, code)), fs.readFileSync(path.join(root, 'ce-data/agencies', code, 'source.json'), 'utf8'), code);
  }
});

test('an edit reaches only the component it belongs to', () => {
  const review = open('DOC'), { draft } = review.state;
  const id = m.core(published('DOC-NOAA'))[0].source_exclusion_id;
  const index = m.core(draft).findIndex(r => r.source_exclusion_id === id);
  m.core(draft)[index].ce_core += ' Reviewed.';
  review.state.draft = additions.plan(draft, { index, kind: 'condition', scope: 'ce' }, 'A new condition.').candidate;
  const noaa = split(review, 'DOC-NOAA');
  assert.ok(m.core(noaa)[0].ce_core.endsWith(' Reviewed.'));
  assert.ok(noaa.categorical_exclusions.exclusion_conditions.some(r => r.condition_text === 'A new condition.'));
  for (const { code } of review.parts) if (code !== 'DOC-NOAA') assert.deepEqual(split(review, code), published(code), code);
});

test('section headings lose the component name, and reviewed headings keep the edit', () => {
  const review = open('DHS'), id = m.core(published('DHS-USCG'))[0].source_exclusion_id;
  const row = review.state.draft.categorical_exclusions.exclusion_details.find(r => r.source_exclusion_id === id);
  const heading = () => split(review, 'DHS-USCG').categorical_exclusions.exclusion_details.find(r => r.source_exclusion_id === id).section_header;
  const name = published('DHS-USCG').agency.name;
  assert.ok(row.section_header.startsWith(name + ': '));
  row.section_header = `${name}: A better heading`; assert.equal(heading(), 'A better heading');
  row.section_header = 'A heading without the name'; assert.equal(heading(), 'A heading without the name');
  const bare = open('DOJ'), usms = m.core(published('DOJ-USMS'))[0].source_exclusion_id;
  const marshal = bare.state.draft.categorical_exclusions.exclusion_details.find(r => r.source_exclusion_id === usms);
  marshal.section_header += ': New heading';
  assert.equal(split(bare, 'DOJ-USMS').categorical_exclusions.exclusion_details.find(r => r.source_exclusion_id === usms).section_header, 'New heading');
});

test('source document and department details go to the files that use them', () => {
  const review = open('DOC'), { draft, original } = review.state;
  const ref = published('DOC-NOAA').references[0];
  const i = original.references.findIndex(r => r.citation === ref.citation);
  draft.references[i].citation += ' (corrected)'; draft.agency.name = 'Department of Commerce';
  assert.equal(split(review, 'DOC-NOAA').references[0].citation, ref.citation + ' (corrected)');
  assert.equal(split(review, 'DOC-NOAA').agency.name, published('DOC-NOAA').agency.name);
  assert.equal(split(review, 'DOC').agency.name, 'Department of Commerce');
});

test('a component reviewed only on its own does not block the others', () => {
  const { parts } = open('DOC');
  assert.deepEqual(parts.map(p => p.code), ['DOC', 'DOC-FIRSTNET', 'DOC-NIST', 'DOC-NOAA', 'DOC-NTIA']);
});

test('separate files are withheld when the review and the component files no longer match', () => {
  const { agency, state } = open('HUD');
  const changed = c.readPublished(agency, root); m.core(changed[0].doc)[0].ce_core += ' Newer text.';
  assert.deepEqual(c.forReview(changed, state, agency), []);
  assert.deepEqual(c.forReview(c.readPublished(agency, root).slice(1), state, agency), []);
  assert.deepEqual(c.readPublished(loadAgencies().find(a => a.code === 'epa'), root), []);
});
