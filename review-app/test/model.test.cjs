const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../model.cjs');
const upstream = path.resolve(process.env.CE_SITE_PATH || path.join(__dirname, '../ce-explorer'));
const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../../ce-data/agencies/DOE/source.json')));
const activeIndex = m.core(source).findIndex(r => r.status === 'active');

test('every supplied JSON leaf is accessible from CE field review', () => {
  const all = new Set();
  m.core(source).forEach((_, index) => m.fieldsFor(source, index).forEach(field => all.add(field.path)));
  assert.deepEqual([...all].sort(), m.leaves(source).map(f => f.path).sort());
  assert.ok(all.size > 0);
});

test('shared EC edit updates 118 linked rows and leaves original untouched', () => {
  const field = m.fieldsFor(source, activeIndex).find(f => f.label === 'circumstance_text');
  assert.equal(field.sharing, 'shared'); assert.equal(field.affected.length, 118);
  assert.throws(() => m.planEdit(source, field.path, 'A proposed revision'), /Confirm/);
  const plan = m.planEdit(source, field.path, 'A proposed revision', true);
  assert.equal(plan.changes.length, 118);
  assert.ok(plan.candidate.categorical_exclusions.exclusion_extraordinary_circumstances.every(r => r.circumstance_text === 'A proposed revision'));
  assert.notEqual(m.get(source, field.path), 'A proposed revision');
});

test('shared nested reference and comments have the same identity across CEs', () => {
  const first = m.fieldsFor(source, activeIndex).find(f => f.section === 'Conditions & procedures' && f.label === 'url');
  const next = m.fieldsFor(source, first.affected.find(i => i !== activeIndex)).find(f => f.key === first.key);
  assert.ok(next); assert.equal(first.affected.length, next.affected.length);
  const plan = m.planEdit(source, first.path, 'https://example.gov/revised', true);
  assert.ok(plan.changes.length > 1);
  assert.ok(plan.field.paths.every(p => m.get(plan.candidate, p) === 'https://example.gov/revised'));
});

test('identical text without an explicit shared identity stays local', () => {
  const doc = m.clone(source);
  doc.categorical_exclusions.exclusion_details[0].intro_text = 'same text';
  doc.categorical_exclusions.exclusion_details[1].intro_text = 'same text';
  const field = m.fieldInfo(doc, '/categorical_exclusions/exclusion_details/0/intro_text');
  assert.equal(field.sharing, 'local'); assert.equal(field.paths.length, 1);
});

test('dataset metadata warns about every record', () => {
  const field = m.fieldInfo(source, '/catalog/is_complete_catalog');
  assert.equal(field.sharing, 'dataset'); assert.equal(field.affected.length, 132);
  assert.throws(() => m.planEdit(source, field.path, false), /Confirm/);
  assert.equal(m.get(m.planEdit(source, field.path, false, true).candidate, field.path), false);
});

test('renaming a shared identifier cannot silently merge existing definitions', () => {
  const rows = source.categorical_exclusions.exclusion_conditions;
  const first = rows[0], other = rows.find(r => r.condition_id !== first.condition_id);
  const pointer = '/categorical_exclusions/exclusion_conditions/0/condition_id';
  assert.throws(() => m.planEdit(source, pointer, other.condition_id, true), /cannot merge/);
});

test('explicit identifier migration keeps all in-dataset foreign keys together', () => {
  const row = m.core(source)[activeIndex];
  const field = m.fieldsFor(source, activeIndex).find(f => f.path.endsWith('/source_exclusion_id'));
  assert.equal(field.sharing, 'identity');
  assert.throws(() => m.planEdit(source, field.path, 'reviewer-supplied-id'), /Confirm/);
  const plan = m.planEdit(source, field.path, 'reviewer-supplied-id', true);
  assert.ok(plan.changes.length > 2);
  for (const rows of Object.values(plan.candidate.categorical_exclusions)) assert.ok(rows.every(r => r.source_exclusion_id !== row.source_exclusion_id));
});

test('undo returns byte-equivalent data; original snapshots and review history retained', () => {
  const field = m.fieldsFor(source, activeIndex).find(f => f.label === 'ce_core');
  const before = m.makeState(source, {});
  const next = m.commitEdit(before, m.planEdit(source, field.path, 'Proposed text'), 'Reviewer');
  assert.equal(next.revision, 1); assert.equal(before.revision, 0);
  assert.deepEqual(m.undoPlan(next).candidate, source);
  assert.deepEqual(next.original, source);
});

test('only existing leaves can be edited; prototype paths and container replacement rejected', () => {
  assert.throws(() => m.planEdit(source, '/categorical_exclusions', {}), /existing field/);
  assert.throws(() => m.planEdit(source, '/__proto__/oops', 'x'), /existing field/);
  assert.throws(() => m.set(source, '/agency/__proto__', {}), /Invalid field/);
  assert.equal({}.oops, undefined);
});
