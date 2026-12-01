const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../model.cjs');
const content = require('../web/content-fields.js');
const upstream = path.resolve(process.env.CE_SITE_PATH || path.join(__dirname, '../ce-explorer'));
const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../../ce-data/agencies/DOE/source.json')));
const active = m.core(source).findIndex(r => r.status === 'active');

test('focused review includes wording but not identifiers, enums, dates or dataset metadata', () => {
  const fields = m.fieldsFor(source, active);
  const selected = content.select(fields);
  for (const name of ['Title', 'Header', 'Introduction', 'Exclusion', 'Condition', 'Extraordinary circumstance', 'CE citation']) assert.ok(selected.some(f => f.name === name), name);
  assert.equal(selected.some(f => f.name === 'Section heading'), fields.some(f => f.label === 'section_header'));
  assert.ok(selected.length < fields.length / 3);
  assert.ok(selected.every(f => f.type === 'string' && !['source_exclusion_id', 'condition_id', 'status', 'issuer', 'url', 'requirement_type'].includes(f.label)));
  assert.ok(!selected.some(f => f.section === 'Dataset metadata'));
  assert.equal(m.fieldsFor(source, active).length, fields.length, 'technical fields stay accessible');
});

test('conditions and instructions share one heading with distinct descriptive labels', () => {
  const fields = ['application_condition', 'application_procedure', 'documentation_requirement', 'interpretive_guidance'].flatMap((kind, index) => [
    { path: `/categorical_exclusions/exclusion_conditions/${index}/condition_text`, type: 'string', value: kind },
    { path: `/categorical_exclusions/exclusion_conditions/${index}/requirement_type`, type: 'string', value: kind }
  ]);
  const selected = content.select(fields);
  assert.deepEqual([...new Set(selected.map(f => f.group))], ['Conditions and instructions']);
  assert.deepEqual(selected.map(f => f.name), ['Condition', 'Application procedure', 'Documentation requirement', 'Interpretive guidance']);
  assert.deepEqual(selected.map(f => [f.path, f.value]), fields.filter(f => f.path.endsWith('/condition_text')).map(f => [f.path, f.value]));
});

test('untyped base-schema conditions remain in the combined section', () => {
  const fields = [{ path: '/categorical_exclusions/exclusion_conditions/0/condition_text', type: 'string', value: 'Original condition text' }];
  const [selected] = content.select(fields);
  assert.equal(selected.group, 'Conditions and instructions');
  assert.equal(selected.name, 'Condition');
  assert.equal(selected.value, fields[0].value);
});

test('focused shared fields retain exact paths, identity, affected records and propagation', () => {
  const focused = content.select(m.fieldsFor(source, active));
  const field = focused.find(f => f.name === 'Extraordinary circumstance');
  assert.equal(field.sharing, 'shared');
  assert.equal(field.affected.length, 118);
  assert.throws(() => m.planEdit(source, field.path, 'Revised wording'), /Confirm/);
  assert.equal(m.planEdit(source, field.path, 'Revised wording', true).changes.length, 118);
});

test('adopted CE review includes snapshot, notes and originating citation without technical pointers', () => {
  const index = m.core(source).findIndex(r => r.adopted);
  const fields = m.fieldsFor(source, index);
  const adopted = content.select(fields).filter(f => f.group === 'Adopted exclusion text');
  for (const label of ['adopted_text', 'notes', 'adopted_from_citation']) assert.ok(adopted.some(f => f.label === label), label);
  assert.ok(!adopted.some(f => f.label.includes('source_exclusion_id')));
});
