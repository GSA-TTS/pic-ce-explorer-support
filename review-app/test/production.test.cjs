const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../model.cjs');
const { createProduction } = require('../production.cjs');
const upstream = path.resolve(process.env.CE_SITE_PATH || path.join(__dirname, '../ce-explorer'));
const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../../ce-data/agencies/DOE/source.json')));
const site = createProduction(upstream);

test('real production pipeline validates 132 records; real Liquid template renders qualifiers and partial adoption', async () => {
  const result = await site.project(source);
  assert.equal(result.ok, true); assert.equal(result.cards.length, 132);
  assert.equal(result.cards.filter(c => c.status === 'deprecated').length, 14);
  const card = result.cards.find(c => c.adoption?.adoption_scope === 'partial');
  const html = await site.render(card);
  for (const phrase of ['Application conditions', 'Documentation requirements', 'Extraordinary circumstances', card.adoption.adopted_from_source_exclusion_id, 'only the specified portion was adopted', 'Compiled reference']) assert.ok(html.includes(phrase), phrase);
});

test('shared edit validates through the same source and aggregate contracts', async () => {
  const index = m.core(source).findIndex(c => c.status === 'active');
  const field = m.fieldsFor(source, index).find(f => f.label === 'circumstance_text');
  const result = await site.project(m.planEdit(source, field.path, field.value + '\nReviewer proposal.', true).candidate);
  assert.equal(result.ok, true);
  assert.equal(result.cards.filter(c => c.extraordinary_circumstance_rows?.some(r => r.circumstance_text.endsWith('Reviewer proposal.'))).length, 118);
});

test('invalid metadata and executable URLs are rejected before rendering', async () => {
  const doc = m.clone(source); doc.published.last_updated = 'not-a-date';
  assert.equal((await site.project(doc)).ok, false);
  doc.published.last_updated = source.published.last_updated;
  doc.references[0].url = 'javascript:alert(1)';
  assert.equal((await site.project(doc)).ok, false);
});

test('L14 deletion marks survive clean and editable previews without changing source spans', async () => {
  const index = m.core(source).findIndex(c => c.citation.endsWith(', L14'));
  const result = await site.project(source);
  const card = result.cards.find(c => c.source_exclusion_id === m.core(source)[index].source_exclusion_id);
  const before = JSON.stringify(source);
  for (const review of [undefined, { source, index }]) {
    const html = await site.render(card, review);
    assert.equal((html.match(/<del>Coast Guard<\/del>/g) || []).length, 2);
    // PIC PR 133 reworded the note; accept either release of the site.
    assert.equal((html.match(/(Marked as deleted in the supplied source|Struck-through text is marked as deleted in the agency's source file):/g) || []).length, 2);
    if (review) assert.ok(html.includes(`data-review-path="/categorical_exclusions/core_exclusions/${index}/ce_core"`));
  }
  const field = m.fieldsFor(source, index).find(f => f.label === 'ce_core');
  assert.deepEqual(field.sourceDeletions, [{end:11,start:0,text:'Coast Guard',type:'deletion'}]);
  const invalid = m.planEdit(source, field.path, field.value.replace('Coast Guard', 'Other words'), true);
  const rejected = await site.project(invalid.candidate);
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.some(e => e.code === 'text_annotation'));
  const valid = m.planEdit(source, field.path, field.value + ' Additional context.', true);
  assert.equal((await site.project(valid.candidate)).ok, true);
  assert.equal(JSON.stringify(source), before);
});

// Removes each review wrapper and its matching </span>. Wrapped text can hold its
// own spans (PIC PR 133 puts screen-reader spans around deleted words), so the
// close is found by counting, not by the first </span>.
function unwrapReview(html) {
  const open = /<span data-review-path="[^"]+">/;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const tag = /<span\b[^>]*>|<\/span>/g;
    tag.lastIndex = m.index + m[0].length;
    let depth = 1, t;
    while (depth && (t = tag.exec(html))) depth += t[0] === '</span>' ? -1 : 1;
    assert.ok(t, 'unbalanced review wrapper');
    html = html.slice(0, m.index) + html.slice(m.index + m[0].length, t.index) + html.slice(t.index + t[0].length);
  }
  return html;
}

test('review annotations preserve production HTML exactly when wrappers and URL annotations are removed', async () => {
  const result = await site.project(source);
  for (const card of result.cards) {
    const index = m.core(source).findIndex(c => c.source_exclusion_id === card.source_exclusion_id);
    const plain = await site.render(card);
    const annotated = await site.render(card, { source, index });
    const restored = unwrapReview(annotated).replace(/ data-review-url="[^"]*"/g, '');
    assert.equal(restored, plain, card.citation);
    assert.ok(annotated.includes(`data-review-path="/categorical_exclusions/core_exclusions/${index}/ce_core"`));
    assert.ok(annotated.includes('data-review-path="/agency/name"'));
    assert.ok(annotated.includes('data-review-path="/agency/legal_reference/citation"'));
    if (card.identity?.legacy_ids?.length) assert.ok(annotated.includes(`/core_exclusions/${index}/identity/legacy_ids/0`));
  }
});

test('duplicate condition wording and nested references retain distinct exact source pointers', async () => {
  const doc = m.clone(source);
  const index = m.core(doc).findIndex(c => c.status === 'active');
  const id = m.core(doc)[index].source_exclusion_id;
  const first = doc.categorical_exclusions.exclusion_conditions.length;
  for (let i = 0; i < 2; i++) doc.categorical_exclusions.exclusion_conditions.push({ source_exclusion_id: id, condition_text: 'Identical words, independent fields.', references: [{ citation: 'The same reference', locator: 'Page 1' }] });
  const result = await site.project(doc);
  assert.equal(result.ok, true);
  const html = await site.render(result.cards.find(c => c.source_exclusion_id === id), { source: doc, index });
  for (const i of [first, first + 1]) {
    assert.ok(html.includes(`data-review-path="/categorical_exclusions/exclusion_conditions/${i}/condition_text"`));
    assert.ok(html.includes(`data-review-path="/categorical_exclusions/exclusion_conditions/${i}/references/0/locator"`));
  }
});
