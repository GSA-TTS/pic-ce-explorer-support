const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

function loadAuthorityCopy() {
  return yaml.load(fs.readFileSync(path.join(__dirname, '../_data/authority.yaml'), 'utf8'));
}

function authorityPresentation(copy) {
  // Only an explicit boolean approval enables claims; missing/string values do not.
  const approved = copy.disclaimer?.approved === true;
  const badge = approved ? copy.badge : copy.pending_badge;
  return { approved, badge };
}

function withAuthorityPresentation(card, copy) {
  const presentation = authorityPresentation(copy);
  const key = card.authoritative === true ? 'authoritative' : 'non_authoritative';
  return { ...card, authority_label: presentation.badge[key] };
}

module.exports = { loadAuthorityCopy, authorityPresentation, withAuthorityPresentation };
