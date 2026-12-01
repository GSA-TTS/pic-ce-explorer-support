(function (root) {
  'use strict';
  const groups = ['Titles & headings', 'Exclusion text', 'Conditions and instructions', 'Extraordinary circumstances', 'Adopted exclusion text', 'Citation'];
  function describe(field, fields) {
    if (field.type !== 'string') return null;
    const path = field.path;
    const direct = path.match(/^\/categorical_exclusions\/(\w+)\/\d+\/(\w+)$/);
    let group, name, hint = '';
    if (direct) {
      const [, table, key] = direct;
      if (table === 'core_exclusions') {
        if (key === 'ce_core') { group = 'Exclusion text'; name = 'Exclusion'; }
        if (key === 'citation') { group = 'Citation'; name = 'CE citation'; }
      }
      if (table === 'exclusion_details') {
        const names = { display_title: 'Title', header: 'Header', section_header: 'Section heading', intro_text: 'Introduction' };
        if (names[key]) { group = 'Titles & headings'; name = names[key]; }
        if (key === 'header') hint = 'Fallback heading on the site; the title takes precedence when supplied. These remain separate fields.';
      }
      if (table === 'exclusion_conditions' && key === 'condition_text') {
        const prefix = path.slice(0, path.lastIndexOf('/'));
        const kind = fields.find(f => f.path === `${prefix}/requirement_type`)?.value;
        group = 'Conditions and instructions';
        name = ({ application_procedure: 'Application procedure', documentation_requirement: 'Documentation requirement', interpretive_guidance: 'Interpretive guidance' })[kind] || 'Condition';
      }
      if (table === 'exclusion_extraordinary_circumstances' && key === 'circumstance_text') { group = 'Extraordinary circumstances'; name = 'Extraordinary circumstance'; }
    }
    const adopted = path.match(/^\/adopted_categorical_exclusions\/\d+\/(\w+)$/);
    if (adopted) {
      name = ({ adopted_text: 'Adopted text snapshot', notes: 'Adoption notes', adopted_from_citation: 'Originating CE citation', adopted_from_locator: 'Adopted subsection' })[adopted[1]];
      if (name) group = 'Adopted exclusion text';
    }
    return group ? { group, name, hint } : null;
  }
  function select(fields) {
    return fields.flatMap(field => {
      const description = describe(field, fields);
      return description ? [{ ...field, ...description }] : [];
    }).sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
  }
  const api = { groups, describe, select };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReviewContent = api;
})(globalThis);
