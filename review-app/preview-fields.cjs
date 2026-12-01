// Source pointers travel with projected objects: identical text need not be shared.
const m = require('./model.cjs');
const escapePart = key => String(key).replace(/~/g, '~0').replace(/\//g, '~1');

function annotate(target, source, prefix) {
  if (!target || typeof target !== 'object' || !source || typeof source !== 'object') return;
  target._review ||= {};
  for (const [key, value] of Object.entries(source)) {
    if (!Object.hasOwn(target, key)) continue;
    // Format spans are validated source data, not editable preview nodes. Adding
    // private _review properties would invalidate their closed schema/renderer.
    if (key === 'ce_core_annotations' || key === 'adopted_text_annotations') continue;
    const pointer = `${prefix}/${escapePart(key)}`;
    if (Array.isArray(value) && value.length && value.every(v => v === null || typeof v !== 'object')) target._review[key] = value.map((_, i) => `${pointer}/${i}`).join(' ');
    else if (value !== null && typeof value === 'object' && Object.keys(value).length) annotate(target[key], value, pointer);
    else target._review[key] = pointer;
  }
}

function mappedCard(card, source, index) {
  const out = m.clone(card), ce = m.core(source)[index];
  if (!ce || ce.source_exclusion_id !== card.source_exclusion_id) throw new Error('Preview identity mismatch');
  const id = ce.source_exclusion_id;
  annotate(out, ce, `/categorical_exclusions/core_exclusions/${index}`);
  out._review.text = `/categorical_exclusions/core_exclusions/${index}/ce_core`;
  const detailIndex = source.categorical_exclusions.exclusion_details?.findIndex(r => r.source_exclusion_id === id) ?? -1;
  if (detailIndex >= 0) annotate(out, source.categorical_exclusions.exclusion_details[detailIndex], `/categorical_exclusions/exclusion_details/${detailIndex}`);
  out._review._display_title = out.display_title ? out._review.display_title : out._review.header;
  out._review.unit_label = source.agency.name ? '/agency/name' : '/agency/abbreviation';
  out._review.unit = out._review.agency_abbreviation = '/agency/abbreviation';
  if (out.source) {
    annotate(out.source, source, '');
    out.source._review.name = out._review.unit_label;
    out.source._review._current_as_of = out.source.published?.current_as_of ? '/published/current_as_of' : undefined;
    if (source.agency.legal_reference) annotate(out.source.legal_reference, source.agency.legal_reference, '/agency/legal_reference');
  }
  for (const [table, cardKey] of [['exclusion_conditions', 'condition_rows'], ['exclusion_extraordinary_circumstances', 'extraordinary_circumstance_rows']]) {
    const rows = (source.categorical_exclusions[table] || []).flatMap((r, i) => r.source_exclusion_id === id ? [{ row: r, index: i }] : []);
    (out[cardKey] || []).forEach((row, i) => annotate(row, rows[i]?.row, `/categorical_exclusions/${table}/${rows[i]?.index}`));
    if (table === 'exclusion_conditions') for (const group of out.requirement_groups || []) {
      const grouped = rows.filter(r => (r.row.requirement_type || 'unspecified') === group.type);
      group.rows.forEach((row, i) => annotate(row, grouped[i]?.row, `/categorical_exclusions/${table}/${grouped[i]?.index}`));
    }
  }
  const adoptionIndex = source.adopted_categorical_exclusions?.findIndex(r => r.source_exclusion_id === id) ?? -1;
  if (out.adoption && adoptionIndex >= 0) {
    const prefix = `/adopted_categorical_exclusions/${adoptionIndex}`;
    const row = source.adopted_categorical_exclusions[adoptionIndex];
    annotate(out.adoption, row, prefix);
    if (Object.hasOwn(row, 'notes')) out.adoption._review.adopted_notes = `${prefix}/notes`;
  }
  return out;
}

function pointerExpression(expression) {
  const name = expression.trim().split(/\s*\|/)[0];
  if (name === 'display_title') return 'e._review._display_title';
  if (name === 'current_as_of') return 'e.source._review._current_as_of';
  if (!/^(?:e|c|x|reference)\.[a-z_]+(?:\.[a-z_]+)*$/.test(name)) return null;
  const at = name.lastIndexOf('.');
  return `${name.slice(0, at)}._review.${name.slice(at + 1)}`;
}

function instrument(template) {
  return template.replace(/{{\s*([\s\S]*?)\s*}}/g, (token, expression, offset) => {
    // Attribute values remain escaped text, not nested HTML markup.
    if (template.lastIndexOf('<', offset) > template.lastIndexOf('>', offset) || /\|\s*set_title/.test(expression)) return token;
    const pointer = pointerExpression(expression);
    return pointer ? `{{ ${expression} | review_field: ${pointer} }}` : token;
  }).replace(/href="({{\s*([\s\S]*?)\s*}})"/g, (attribute, token, expression) => {
    const pointer = pointerExpression(expression);
    return pointer ? `${attribute} data-review-url="{{ ${pointer} }}"` : attribute;
  });
}

module.exports = { mappedCard, instrument };
