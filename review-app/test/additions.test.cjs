const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../model.cjs');
const a = require('../additions.cjs');
const { createProduction } = require('../production.cjs');
const upstream = path.resolve(process.env.CE_SITE_PATH || path.join(__dirname, '../ce-explorer'));
const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../../ce-data/agencies/DOE/source.json')));
const index = m.core(source).findIndex(c => c.status === 'active');
const site = createProduction(upstream);

test('append every requirement kind and EC, validate, render in the real template and undo exactly', async () => {
  for (const kind of ['condition', 'procedure', 'documentation', 'guidance', 'circumstance']) {
    const plan = a.plan(source, { index, kind, scope: 'ce' }, `Reviewer ${kind} text.`);
    assert.deepEqual(plan.field.affected, [index]);
    assert.equal(plan.changes.length, 1);
    const result = await site.project(plan.candidate);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    const card = result.cards.find(c => c.source_exclusion_id === m.core(source)[index].source_exclusion_id);
    assert.ok((await site.render(card)).includes(`Reviewer ${kind} text.`));
    assert.deepEqual(m.undoPlan(m.commitEdit(m.makeState(source, {}), plan, 'Test')).candidate, source);
  }
});

test('new shared text is explicit, requires confirmation, and propagates later edits to exactly its uses', async () => {
  const request = { index, kind: 'condition', scope: 'active' };
  assert.throws(() => a.plan(source, request, 'New condition'), /Confirm/);
  const plan = a.plan(source, request, 'New condition', true);
  assert.equal(plan.field.affected.length, 118);
  assert.equal(plan.field.sharing, 'shared');
  assert.equal(plan.changes.length, 118);
  const result = await site.project(plan.candidate);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(m.planEdit(plan.candidate, plan.field.path, 'Revised condition', true).changes.length, 118);
  assert.deepEqual(m.undoPlan(m.commitEdit(m.makeState(source, {}), plan, 'Test')).candidate, source);
});

test('absent detail field and absent table can be added without inventing other fields; undo removes insertions', async () => {
  const doc = m.clone(source);
  const id = m.core(doc)[index].source_exclusion_id;
  const detail = doc.categorical_exclusions.exclusion_details.find(d => d.source_exclusion_id === id);
  delete detail.display_title;
  const plan = a.plan(doc, { index, kind: 'title' }, 'A newly supplied title');
  assert.equal((await site.project(plan.candidate)).ok, true);
  assert.deepEqual(m.undoPlan(m.commitEdit(m.makeState(doc, {}), plan, 'Test')).candidate, doc);
  delete doc.categorical_exclusions.exclusion_conditions;
  const newTable = a.plan(doc, { index, kind: 'condition' }, 'First condition');
  assert.equal((await site.project(newTable.candidate)).ok, true);
  assert.deepEqual(m.undoPlan(m.commitEdit(m.makeState(doc, {}), newTable, 'Test')).candidate, doc);
  doc.categorical_exclusions.exclusion_conditions = [];
  delete doc.categorical_exclusions.exclusion_details;
  assert.equal(m.title(doc, index), m.core(doc)[index].citation);
  const detailTable = a.plan(doc, { index, kind: 'title' }, 'First title');
  assert.equal((await site.project(detailTable.candidate)).ok, true);
  assert.deepEqual(m.undoPlan(m.commitEdit(m.makeState(doc, {}), detailTable, 'Test')).candidate, doc);
});

test('addition allowlist rejects existing headings, invalid scopes, prototype keys, blank text and non-adopted notes', () => {
  assert.throws(() => a.plan(source, { index, kind: 'title' }, 'Duplicate'), /already exists/);
  assert.throws(() => a.plan(source, { index, kind: '__proto__' }, 'Unsafe'), /Unknown/);
  assert.throws(() => a.plan(source, { index, kind: 'condition', scope: 'everyone' }, 'Unsafe'), /scope/);
  assert.throws(() => a.plan(source, { index, kind: 'condition' }, '  '), /Enter text/);
  assert.throws(() => a.plan(source, { index: -1, kind: 'condition' }, 'Unsafe'), /Unknown/);
  const retired = m.core(source).findIndex(c => c.status === 'deprecated');
  assert.throws(() => a.plan(source, { index: retired, kind: 'circumstance', scope: 'active' }, 'Unsafe', true), /scope/);
  assert.throws(() => a.plan(source, { index, kind: 'adoption_notes' }, 'Unsafe'), /no adoption/);
});

test('comments follow one insertion, do not leak onto the next insertion, and survive undo', () => {
  const request = { index, kind: 'condition' };
  const pending = a.describe(source, index, 'condition');
  const initial = m.makeState(source, {});
  initial.comments.push({ id: 'pending', key: pending.key, path: pending.path, affected: [index], text: 'Please supply this condition.' });
  const first = a.plan(source, request, 'First proposed condition');
  const one = m.commitEdit(initial, first, 'Test');
  assert.equal(one.comments[0].key, first.field.key);
  const second = a.plan(one.draft, request, 'Second proposed condition');
  const two = m.commitEdit(one, second, 'Test');
  assert.equal(two.comments[0].key, first.field.key);
  assert.notEqual(two.comments[0].key, second.field.key);
  const undoSecond = m.undoPlan(two);
  assert.equal(undoSecond.comments[0].key, first.field.key);
  const undoFirst = m.undoPlan({ ...two, draft: undoSecond.candidate, comments: undoSecond.comments, history: two.history.map(h => h.id === undoSecond.entry.id ? { ...h, undone: true } : h) });
  assert.equal(undoFirst.comments[0].key, pending.key);
  assert.deepEqual(undoFirst.candidate, source);
});

test('shared missing-text slots have one comment identity across all active CEs', () => {
  const indices = m.core(source).flatMap((c, i) => c.status !== 'deprecated' ? [i] : []);
  assert.equal(a.describe(source, indices[0], 'condition', 'active').key, a.describe(source, indices[1], 'condition', 'active').key);
  assert.notEqual(a.describe(source, indices[0], 'condition').key, a.describe(source, indices[1], 'condition').key);
});
