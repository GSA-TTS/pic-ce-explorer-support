'use strict';
const $ = id => document.getElementById(id);
let session, fields = [], additions = [], selected = 0, activeField = null, view = 'preview', editorMode = 'comment', sequence = 0, messageTimer;
let visiblePaths = new Set();
const label = key => ({ ce_core: 'Exclusion text', source_exclusion_id: 'CE identifier', condition_text: 'Requirement text', circumstance_text: 'Extraordinary circumstance text', adopted_text: 'Adopted text snapshot', intro_text: 'Introductory text', display_title: 'Display title', requirement_type: 'Requirement type' })[key] || key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const printable = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '(not in original)';
// Pages are served under /<agency>/; requests go to that agency's API.
const BASE = window.location.pathname.replace(/\/[^/]*$/, '');
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };

function notify(text, error = false) {
  clearTimeout(messageTimer); $('message').textContent = text; $('message').className = error ? 'error' : '';
  messageTimer = setTimeout(() => { $('message').textContent = ''; }, error ? 15000 : 7000);
}
async function api(url, body) {
  const response = await fetch(BASE + url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': session.token }, body: JSON.stringify({ ...body, author: $('reviewer').value, revision: session.revision }) } : {});
  const data = await response.json();
  if (response.status === 401 && data.login) window.location.assign(data.login);
  if (!response.ok) { const error = new Error(data.error || 'Request failed'); error.details = data.errors || []; error.status = response.status; throw error; }
  return data;
}
function updateSession(data) {
  session = data; renderCatalog(); renderActivity(); renderExport();
  const { abbreviation, heading } = session.agency;
  document.title = `${abbreviation} Content Review · Environmental Review Exchange`;
  document.querySelectorAll('.agency-abbreviation').forEach(node => { node.textContent = abbreviation; });
  $('agency-heading').textContent = heading.toUpperCase();
  document.querySelector('#addition-scope option[value="active"]').textContent = `All active ${abbreviation} exclusions`;
  $('comment-text').placeholder = `What should ${abbreviation} confirm or correct?`;
  const changed = session.history.filter(h => !h.undone).length;
  const open = session.comments.filter(c => !c.resolved).length;
  $('activity-total').textContent = changed + open;
  $('save-status').textContent = `${session.hosted ? 'Saved to shared pilot database' : 'Saved on this computer'} · revision ${session.revision} · ${changed} proposed edit${changed === 1 ? '' : 's'} · ${open} open comment${open === 1 ? '' : 's'}`;
  $('workspace-badge').textContent = session.hosted ? 'SHARED PILOT' : 'LOCAL DRAFT';
  $('sign-out').hidden = !session.hosted;
  $('workspace-boundary').textContent = session.hosted ? 'Source JSON stays untouched · Shared pilot password · Reviewer names are self-reported' : 'Source JSON stays untouched · Local workspace, no authentication';
  $('template-note').textContent = `Actual detail template and styles · upstream ${(session.renderer?.upstreamCommit || session.evidence.upstreamCommit).slice(0, 8)}. Turn controls off for the clean page. Fetch timestamps and source status are review placeholders, not a live harvest or agency verification.`;
  if (session.upstreamChanged) notify('The source file has changed since this review began. This workspace keeps its original snapshot; export your review before starting a new one.', true);
}
// A department's review covers several agency files; let the reviewer pick which to export.
function renderExport() {
  const parts = session.components || [], select = $('export-component'), chosen = select.value || 'all';
  $('export-component-label').hidden = !parts.length;
  if (!parts.length) return;
  const option = (value, text) => { const node = el('option', '', text); node.value = value; return node; };
  const count = part => `${part.records} CE${part.records === 1 ? '' : 's'}${part.edited ? `, ${part.edited} edited` : ''}`;
  select.replaceChildren(option('all', `All ${parts.length} agency files, separately (ZIP)`), ...parts.map(part => option(part.code, `${part.code} · ${part.name} (${count(part)})`)), option('combined', 'One combined file for the department'));
  select.value = chosen;
  const value = select.value, shared = parts.filter(part => part.ownWorkspace && (value === part.code || value === 'all' || value === 'combined'));
  $('export-file').href = 'api/export/source' + (value === 'combined' ? '' : `?component=${encodeURIComponent(value)}`);
  $('export-file').textContent = value === 'all' ? 'Export edited CE JSON files ↓' : 'Export edited CE JSON file ↓';
  $('export-component-note').hidden = !shared.length;
  $('export-component-note').textContent = shared.length ? `${shared.map(part => part.code).join(', ')} also ${shared.length === 1 ? 'has its own workspace' : 'have their own workspaces'}. Edits made there are not in this export.` : '';
}
function renderCatalog() {
  const query = $('ce-search').value.toLowerCase().trim(), filter = $('ce-filter').value;
  const affected = new Set(activeField?.affected || []);
  const sharing = activeField && ['shared', 'dataset'].includes(activeField.sharing);
  const records = session.records.filter(r => (!query || `${r.title} ${r.citation} ${r.id}`.toLowerCase().includes(query)) && (filter === 'all' || filter === r.status || filter === 'comments' && r.comments > 0 || filter === 'changed' && r.changed || filter === 'unreviewed' && !r.reviewed));
  records.sort((a, b) => a.citation.localeCompare(b.citation, undefined, { numeric: true }));
  $('record-count').textContent = records.length;
  $('progress').textContent = `${session.records.filter(r => r.reviewed).length} / ${session.records.length} marked reviewed · ${session.records.filter(r => r.status === 'active').length} active`;
  $('ce-list').replaceChildren();
  for (const record of records) {
    const button = el('button', `ce-item${selected === record.index ? ' selected' : ''}${sharing && affected.has(record.index) ? ' affected' : ''}`);
    button.type = 'button'; button.setAttribute('aria-current', selected === record.index ? 'true' : 'false');
    if (sharing && affected.has(record.index)) button.title = 'Uses the selected shared field';
    button.append(el('span', 'citation', record.citation), el('span', 'ce-name', record.title));
    const flags = el('span', 'record-flags');
    if (record.status === 'deprecated') flags.append(el('span', 'flag', 'Deprecated'));
    if (record.adopted) flags.append(el('span', 'flag', 'Adopted'));
    if (record.comments) flags.append(el('span', 'flag comment', `${record.comments} comments`));
    if (record.changed) flags.append(el('span', 'flag edit', 'Edited'));
    if (record.reviewed) flags.append(el('span', 'flag reviewed', 'Reviewed'));
    button.append(flags); button.addEventListener('click', () => loadCE(record.index, sharing ? activeField.key : null));
    $('ce-list').append(button);
  }
  if (!records.length) $('ce-list').append(el('div', 'empty-state', 'No matching records. Try another search or filter.'));
}
function hasUnsaved() { return activeField && ($('edit-value').value !== printable(activeField.value) || $('comment-text').value.trim().length > 0); }
function canLeaveField() { return !hasUnsaved() || window.confirm('Discard unsaved field text? Saved edits and comments will be kept.'); }
async function loadCE(index, keepKey = null, keepPath = null, afterSave = false) {
  if (!afterSave && !canLeaveField()) return;
  $('comment-text').value = '';
  const request = ++sequence;
  selected = index;
  try {
    const data = await api(`/api/fields?ce=${index}`);
    if (request !== sequence) return;
    if (data.revision !== session.revision) updateSession(await api('/api/session'));
    fields = data.fields; additions = data.additions || []; visiblePaths = new Set();
    const record = session.records.find(r => r.index === selected);
    $('ce-title').textContent = record.title; $('ce-citation').textContent = record.citation;
    $('mark-reviewed').disabled = false; $('mark-reviewed').textContent = record.reviewed ? '✓ Marked reviewed' : 'Mark reviewed';
    $('deprecated-note').hidden = record.status !== 'deprecated';
    $('field-total').textContent = fields.length;
    activeField = fields.find(f => f.path === keepPath) || fields.find(f => f.key === keepKey) || additions.find(f => f.key === keepKey || f.path === keepPath) || null;
    renderFields(); renderContent(); renderAllFields(); renderEditor(); renderCatalog(); renderActivity();
    $('site-preview').src = `${BASE}/api/preview?ce=${index}&revision=${session.revision}&review=1`;
  } catch (error) { notify(error.message, true); }
}
function renderFields() {
  const query = $('field-search').value.toLowerCase(), section = $('field-section').value;
  const groups = new Map();
  for (const field of fields.filter(f => (!section || f.section === section) && `${f.label} ${f.context} ${printable(f.value)} ${f.path}`.toLowerCase().includes(query))) {
    if (!groups.has(field.section)) groups.set(field.section, []); groups.get(field.section).push(field);
  }
  $('field-list').replaceChildren();
  for (const [sectionName, rows] of groups) {
    $('field-list').append(el('div', 'field-section-title', sectionName));
    for (const field of rows) {
      const button = el('button', `field-row${activeField?.path === field.path ? ' selected' : ''}`);
      button.type = 'button'; button.title = field.path;
      button.setAttribute('aria-label', `Review ${label(field.label)} · ${field.context || field.section}${['shared', 'dataset'].includes(field.sharing) ? ` · shared by ${field.affected.length} CEs` : ''}`);
      const heading = el('span', 'field-row-title'); heading.append(el('span', '', `${field.changed ? '● ' : ''}${label(field.label)}`));
      if (field.sharing === 'shared' || field.sharing === 'dataset') heading.append(el('span', 'shared-pill', `${field.affected.length} CEs`));
      else if (field.sharing === 'identity') heading.append(el('span', 'shared-pill', 'Linked ID'));
      const count = field.comments.filter(c => !c.resolved).length;
      if (count) heading.append(el('span', 'flag comment', count));
      button.append(heading, el('span', 'field-row-value', printable(field.value)));
      button.addEventListener('click', () => selectField(field)); $('field-list').append(button);
    }
  }
  if (!groups.size) $('field-list').append(el('div', 'empty-state', 'No fields match this filter.'));
}
function selectField(field, intent = 'comment') {
  if (!canLeaveField()) return;
  $('comment-text').value = ''; activeField = field; editorMode = intent;
  renderFields(); renderContent(); renderEditor(); renderCatalog(); renderAllFields(); highlightPreview();
  $('field-editor').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $(intent === 'edit' ? 'edit-value' : 'comment-text').focus();
}
function renderContent() {
  const content = ReviewContent.select(fields).filter(f => !visiblePaths.has(f.path) || !f.value);
  $('addition-fields').replaceChildren();
  const missing = el('section', 'content-group');
  missing.append(el('h3', '', 'Add text'));
  for (const field of additions.filter(f => f.addition.scope === 'ce')) {
    const row = el('div', 'missing-text-row');
    row.append(el('span', '', field.label));
    const add = el('button', 'button secondary', field.repeatable ? 'Add another' : 'Add text');
    add.setAttribute('aria-label', `Add ${field.label.toLowerCase()}`);
    add.type = 'button'; add.addEventListener('click', () => selectField(field, 'edit'));
    const comment = el('button', 'button secondary', 'Comment');
    comment.setAttribute('aria-label', `Comment on missing ${field.label.toLowerCase()}`);
    comment.type = 'button'; comment.addEventListener('click', () => selectField(field));
    row.append(add, comment);
    if (field.comments.length) row.append(el('span', 'flag comment', `${field.comments.filter(c => !c.resolved).length} open comments`));
    missing.append(row);
  }
  $('addition-fields').append(missing);
  $('content-fields').replaceChildren();
  for (const section of ReviewContent.groups) {
    const rows = content.filter(f => f.group === section);
    if (!rows.length) continue;
    const group = el('section', 'content-group');
    group.append(el('h3', '', section));
    rows.forEach((field, index) => {
      const name = `${field.name}${rows.filter(f => f.name === field.name).length > 1 ? ` ${rows.slice(0, index + 1).filter(f => f.name === field.name).length}` : ''}`;
      const row = el('article', `content-card${field.path === activeField?.path ? ' selected' : ''}`);
      row.dataset.path = field.path;
      const heading = el('div', 'content-card-heading');
      heading.append(el('h4', '', name));
      if (field.sharing === 'shared') heading.append(el('span', 'shared-pill', `Shared by ${field.affected.length} CEs`));
      row.append(heading);
      if (field.hint) row.append(el('p', 'content-hint', field.hint));
      const prefix = field.path.slice(0, field.path.lastIndexOf('/'));
      const locator = fields.find(f => f.path.startsWith(`${prefix}/references/`) && f.label === 'locator');
      if (locator) row.append(el('p', 'content-source', `Source: ${locator.value}`));
      row.append(el('div', 'content-value', field.value || '(No text supplied)'));
      const actions = el('div', 'content-actions');
      const comment = el('button', 'button secondary', 'Comment'); comment.type = 'button';
      comment.setAttribute('aria-label', `Comment on ${name}`);
      comment.addEventListener('click', () => selectField(field));
      const edit = el('button', 'button secondary', 'Suggest an edit'); edit.type = 'button';
      edit.setAttribute('aria-label', `Suggest an edit to ${name}`);
      edit.addEventListener('click', () => selectField(field, 'edit'));
      actions.append(comment, edit);
      const open = field.comments.filter(c => !c.resolved).length;
      if (open) actions.append(el('span', 'flag comment', `${open} open comment${open === 1 ? '' : 's'}`));
      if (field.changed) actions.append(el('span', 'flag edit', 'Edit proposed'));
      row.append(actions); group.append(row);
    });
    $('content-fields').append(group);
  }
  if (!content.length) $('content-fields').append(el('p', 'empty-state', 'No other hidden review wording. All supplied fields are available under Technical details.'));
}
function renderAllFields() {
  const query = $('field-search').value.toLowerCase(), sectionFilter = $('field-section').value;
  const shown = fields.filter(f => (!sectionFilter || f.section === sectionFilter) && `${f.label} ${f.context} ${printable(f.value)} ${f.path}`.toLowerCase().includes(query));
  $('all-fields').replaceChildren();
  for (const section of [...new Set(shown.map(f => f.section))]) {
    const group = el('section', 'data-group'); group.append(el('h4', '', section));
    for (const field of shown.filter(f => f.section === section)) {
      const row = el('div', `data-field${field.path === activeField?.path ? ' selected' : ''}`);
      const heading = el('div', 'data-field-head');
      heading.append(el('strong', '', label(field.label)));
      const button = el('button', 'button secondary', `Review${field.sharing === 'shared' || field.sharing === 'dataset' ? ` · shared by ${field.affected.length}` : ''}`);
      button.setAttribute('aria-label', `Review ${label(field.label)} at ${field.path}`);
      button.type = 'button'; button.addEventListener('click', () => { selectField(field); $('field-editor').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
      heading.append(button); row.append(heading, el('div', 'data-value', printable(field.value)), el('div', 'data-path', field.path)); group.append(row);
    }
    $('all-fields').append(group);
  }
}
function renderEditor() {
  const field = activeField;
  document.querySelector('.inspector').hidden = !field;
  document.querySelector('.workspace').classList.toggle('editing', !!field);
  $('field-editor').hidden = !field; if (!field) return;
  const content = ReviewContent.describe(field, fields);
  $('field-group').textContent = content?.group || field.section; $('field-name').textContent = content?.name || label(field.label); $('field-path').textContent = field.path;
  $('edit-value').value = printable(field.value); $('confirm-shared').checked = false;
  $('addition-scope-label').hidden = !field.addition || !field.repeatable || session.records[selected].status === 'deprecated';
  $('addition-scope').value = field.addition?.scope || 'ce';
  $('value-label').textContent = field.addition ? `New ${field.label.toLowerCase()}` : 'Proposed field value';
  $('view-original').hidden = !!field.addition;
  $('field-errors').textContent = ''; $('original-value').hidden = true; $('original-value').textContent = printable(field.original);
  $('type-help').textContent = field.type === 'boolean' ? 'Enter true or false (JSON boolean).' : field.type === 'string' ? 'Suggest corrected wording. Line breaks are preserved; the original source stays unchanged.' : 'Enter valid JSON of the correct type. Invalid edits are rejected without changing the draft.';
  if (field.sourceDeletions?.length) $('type-help').textContent += ` Source deletion marks apply to ${field.sourceDeletions.map(mark => `“${mark.text}”`).join(', ')}. Keep those words in this plain-text field; the preview adds strikethrough. Edits that invalidate the marks are rejected. A formatting editor is not included.`;
  const confirm = ['shared', 'dataset', 'identity'].includes(field.sharing);
  $('shared-warning').hidden = !confirm; $('confirm-label').hidden = !confirm;
  if (confirm) {
    $('shared-heading').textContent = field.sharing === 'identity' ? 'You are editing a linked identifier' : `This affects ${field.affected.length - (field.affected.includes(selected) ? 1 : 0)} other exclusions`;
    $('shared-explanation').textContent = field.addition ? `This adds the new wording to every active ${session.agency.abbreviation} exclusion as one shared definition. Existing requirements remain unchanged.` : field.sharing === 'identity' ? `This proposes an identity migration across ${field.paths.length} linked references. Do not mint replacement UUIDs. Supply a reviewed identifier only; changes remain proposals, not published updates.` : field.sharing === 'dataset' ? 'Dataset metadata applies to every CE. Saving updates the one source declaration, not individual copies.' : 'A comment here appears with every CE that uses this text. An edit updates all of those CEs together.';
    $('confirm-text').textContent = field.sharing === 'identity' ? 'I intend to change this identifier and all linked references.' : `I understand this edit affects all ${field.affected.length} CEs.`;
    $('affected-count').textContent = `See all ${field.affected.length} affected CEs`;
    $('affected-list').replaceChildren();
    for (const index of field.affected) {
      const record = session.records.find(r => r.index === index);
      const button = el('button', 'affected-item', `${record.citation} · ${record.title}`); button.type = 'button';
      button.addEventListener('click', () => loadCE(index, field.key)); $('affected-list').append(button);
    }
  }
  $('save-edit').textContent = field.sharing === 'shared' || field.sharing === 'dataset' ? `Save for ${field.affected.length} CEs` : field.addition ? 'Add proposed text' : 'Save proposed edit';
  $('comment-count').textContent = `(${field.comments.length})`;
  $('comment-thread').replaceChildren();
  for (const comment of field.comments) {
    const box = el('article', `comment${comment.resolved ? ' resolved' : ''}`);
    box.append(el('div', 'comment-meta', `${comment.author} · ${new Date(comment.at).toLocaleString()}${comment.resolved ? ' · Resolved' : ''}`), el('div', 'comment-text', comment.text));
    const button = el('button', '', comment.resolved ? 'Reopen comment' : 'Resolve comment'); button.type = 'button';
    button.addEventListener('click', () => mutate('/api/resolve', { id: comment.id, resolved: !comment.resolved }, 'Comment updated.')); box.append(button); $('comment-thread').append(box);
  }
  if (!field.comments.length) $('comment-thread').append(el('p', 'help', field.sharing === 'shared' ? 'Comments on this shared field appear for every affected CE.' : 'No comments on this field yet.'));
  setEditorMode(editorMode);
}
function setEditorMode(mode, focus = false) {
  editorMode = mode;
  $('edit-form').hidden = mode !== 'edit';
  document.querySelector('.comment-area').hidden = mode !== 'comment';
  $('comment-mode').setAttribute('aria-pressed', String(mode === 'comment'));
  $('edit-mode').setAttribute('aria-pressed', String(mode === 'edit'));
  if (activeField?.sharing === 'shared') $('shared-heading').textContent = `${mode === 'edit' ? 'This affects' : 'Shared with'} ${activeField.affected.length - (activeField.affected.includes(selected) ? 1 : 0)} other exclusions`;
  if (focus) $(mode === 'edit' ? 'edit-value' : 'comment-text').focus();
}
function renderActivity() {
  if (!session) return;
  $('activity-list').replaceChildren();
  const comments = session.comments.filter(c => c.affected.includes(selected));
  const edits = session.history.filter(h => h.affected.includes(selected));
  for (const item of [...comments.map(c => ({ ...c, kind: 'Comment' })), ...edits.map(h => ({ ...h, kind: h.undone ? 'Undone edit' : 'Proposed edit' }))].sort((a, b) => b.at.localeCompare(a.at))) {
    const box = el('article', 'activity-card'); box.append(el('div', 'comment-meta', `${item.kind} · ${item.author} · ${new Date(item.at).toLocaleString()}`), el('h4', '', label(item.label)), el('p', '', item.text || `${item.changedFields} field occurrence(s) changed · ${item.affected.length} affected CE(s)`));
    if (item.resolved) box.append(el('span', 'flag', 'Resolved'));
    const field = [...fields, ...additions].find(f => f.key === (item.key || item.field) || f.key === item.additionKey);
    if (field) { const button = el('button', 'button secondary', 'Open field'); button.addEventListener('click', () => { if (!canLeaveField()) return; selectField(field); setView(field.addition ? 'content' : visiblePaths.has(field.path) ? 'preview' : 'fields'); }); box.append(button); }
    $('activity-list').append(box);
  }
  if (!comments.length && !edits.length) $('activity-list').append(el('div', 'empty-state', 'No feedback for this CE yet. Choose a field to begin.'));
  $('undo').disabled = !session.history.some(h => !h.undone);
}
function setView(next) {
  view = next;
  for (const key of ['content', 'preview', 'fields', 'activity']) { $(`${key}-tab`).setAttribute('aria-selected', String(key === next)); $(`${key}-panel`).hidden = key !== next; }
  if (next === 'preview') highlightPreview();
}
function highlightPreview() {
  const frame = $('site-preview'), doc = frame.contentDocument;
  if (!doc?.body) return;
  doc.body.classList.toggle('review-enabled', $('review-controls').checked);
  let count = 0;
  for (const node of doc.querySelectorAll('[data-review-path], [data-review-url]')) {
    const paths = (node.dataset.reviewPath || node.dataset.reviewUrl || '').split(' ');
    const match = !!activeField && !activeField.addition && paths.some(path => activeField.paths.includes(path)) && $('review-controls').checked;
    node.classList.toggle('review-highlight', match);
    if (match) count++;
  }
  $('highlight-status').hidden = !activeField;
  $('jump-highlight').hidden = !count;
  $('highlight-status').textContent = count ? `${label(activeField.label)} · ${count} location${count === 1 ? '' : 's'} highlighted. Amber records in the CE list use this shared field.` : 'Review controls are off, or this field is not displayed by the site template. Missing and hidden wording is available in its own tab.';
  resizePreview();
}
function resizePreview() {
  const frame = $('site-preview'), doc = frame.contentDocument;
  if (!doc?.body || $('preview-panel').hidden) return;
  frame.style.height = '800px';
  frame.style.height = `${Math.max(800, doc.body.scrollHeight + 40)}px`;
}
function preparePreview() {
  const doc = $('site-preview').contentDocument;
  if (!doc?.body) return;
  visiblePaths = new Set();
  const locations = [...doc.querySelectorAll('[data-review-path], [data-review-url]')].flatMap(node => (node.dataset.reviewPath || node.dataset.reviewUrl || '').split(' ').map(path => ({ node, path })));
  for (const { node, path } of locations) {
    const field = fields.find(f => f.path === path);
    if (!field) continue;
    visiblePaths.add(path);
    const actions = doc.createElement('span'); actions.className = 'review-actions';
    const description = ReviewContent.describe(field, fields)?.name || label(field.label);
    for (const intent of ['comment', 'edit']) {
      const button = doc.createElement('button'); button.type = 'button';
      button.textContent = intent === 'edit' ? (field.value === '' ? 'Add text' : 'Edit') : 'Comment';
      button.setAttribute('aria-label', `${intent === 'edit' ? 'Edit' : 'Comment on'} ${description}`);
      button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); selectField(field, intent); });
      actions.append(button);
    }
    if (['shared', 'dataset'].includes(field.sharing)) {
      const badge = doc.createElement('span'); badge.textContent = `${field.affected.length - 1} other exclusions`; actions.append(badge);
    }
    const comments = field.comments.filter(c => !c.resolved).length;
    if (comments) { const badge = doc.createElement('span'); badge.textContent = `${comments} comment${comments === 1 ? '' : 's'}`; actions.append(badge); }
    if (field.changed) { const badge = doc.createElement('span'); badge.textContent = 'Edit proposed'; actions.append(badge); }
    // Keep buttons outside links (nested interactive elements are inaccessible).
    const anchor = node.closest('a');
    (anchor || node).after(actions);
    if (field.value === '' && node.dataset.reviewPath) {
      const placeholder = doc.createElement('span'); placeholder.className = 'review-actions review-empty'; placeholder.textContent = `${description}: no text supplied`; node.after(placeholder);
    }
  }
  doc.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (link?.getAttribute('href') === '/') { event.preventDefault(); notify('Use the CE list to move between records.'); }
  });
  renderContent(); highlightPreview();
  doc.fonts?.ready.then(resizePreview);
}
async function mutate(url, body, success) {
  if (!$('reviewer').value.trim()) { $('reviewer').focus(); return notify('Enter your reviewer name before saving feedback.', true); }
  const editorText = $('edit-value').value, commentText = $('comment-text').value;
  const pendingEdit = activeField && editorText !== printable(activeField.value);
  try {
    const undone = url === '/api/undo' ? session.history.findLast(h => !h.undone) : null;
    const data = await api(url, body);
    const toMissing = undone?.additionKey && activeField?.key === undone.field;
    const keepPath = toMissing ? null : activeField?.path;
    const keepKey = url === '/api/add' ? data.history.at(-1).field : toMissing ? undone.additionKey : activeField?.key;
    updateSession(data); await loadCE(selected, keepKey, keepPath, true);
    if (!['/api/field', '/api/add'].includes(url) && pendingEdit) $('edit-value').value = editorText;
    if (url !== '/api/comment') $('comment-text').value = commentText;
    notify(success); return true;
  }
  catch (error) {
    const details = error.details.map(e => `${e.path || 'Dataset'}: ${e.message}`).join('\n');
    $('field-errors').textContent = `${error.message}${details ? '\n'+details : ''}`; notify(error.message, true);
    if (error.status === 409) { updateSession(await api('/api/session')); }
    return false;
  }
}
// The reviewer name is remembered per agency (DOE keeps its original key).
const reviewerKey = `${BASE.slice(1) || 'doe'}-reviewer`;
$('reviewer').value = localStorage.getItem(reviewerKey) || '';
$('sign-out').addEventListener('click', async () => {
  if (!canLeaveField()) return;
  try {
    const response = await fetch(BASE + '/logout', { method: 'POST', headers: { 'X-Review-Token': session.token } });
    if (!response.ok) throw new Error('Could not sign out. Please try again.');
    $('comment-text').value = ''; activeField = null;
    window.location.assign('/login');
  } catch (error) { notify(error.message, true); }
});
$('reviewer').addEventListener('input', () => localStorage.setItem(reviewerKey, $('reviewer').value));
for (const id of ['ce-search', 'ce-filter']) $(id).addEventListener(id === 'ce-search' ? 'input' : 'change', () => session && renderCatalog());
for (const id of ['field-search', 'field-section']) $(id).addEventListener(id === 'field-search' ? 'input' : 'change', () => { renderFields(); renderAllFields(); });
for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => setView(button.dataset.view));
$('comment-mode').addEventListener('click', () => setEditorMode('comment', true));
$('edit-mode').addEventListener('click', () => setEditorMode('edit', true));
$('review-controls').addEventListener('change', highlightPreview);
$('export-component').addEventListener('change', renderExport);
$('add-text').addEventListener('click', () => setView('content'));
$('addition-scope').addEventListener('change', () => {
  const field = activeField;
  if (!field?.addition) return;
  const text = $('edit-value').value, comment = $('comment-text').value;
  const next = additions.find(f => f.addition.kind === field.addition.kind && f.addition.scope === $('addition-scope').value);
  if (next) { activeField = next; renderEditor(); renderCatalog(); $('edit-value').value = text; $('comment-text').value = comment; }
});
$('close-editor').addEventListener('click', () => {
  if (!canLeaveField()) return;
  const previousPath = activeField?.path;
  $('comment-text').value = ''; activeField = null;
  renderEditor(); renderFields(); renderContent(); renderAllFields(); renderCatalog();
  highlightPreview();
  const button = [...document.querySelectorAll('#content-fields article')].find(row => row.dataset.path === previousPath)?.querySelector('button');
  (button || $(`${view}-tab`)).focus({ preventScroll: true });
});
window.addEventListener('beforeunload', event => { if (hasUnsaved()) { event.preventDefault(); event.returnValue = ''; } });
$('view-original').addEventListener('click', () => { $('original-value').hidden = !$('original-value').hidden; });
$('edit-form').addEventListener('submit', async event => {
  event.preventDefault(); if (!activeField) return;
  if (!$('confirm-label').hidden && !$('confirm-shared').checked) { $('field-errors').textContent = 'Confirm the affected CEs or linked references before saving this edit.'; $('confirm-shared').focus(); return; }
  let value = $('edit-value').value;
  if (activeField.type !== 'string') { try { value = JSON.parse(value); } catch { $('field-errors').textContent = 'Enter valid JSON (for example true, false, a number, or an array).'; return; } }
  $('save-edit').disabled = true;
  await mutate(activeField.addition ? '/api/add' : '/api/field', { path: activeField.path, addition: activeField.addition, value, confirmed: $('confirm-shared').checked }, 'Proposed text saved. Production validation passed; source file unchanged.');
  $('save-edit').disabled = false;
});
$('comment-form').addEventListener('submit', async event => { event.preventDefault(); if (!activeField) return; const ok = await mutate('/api/comment', { path: activeField.path, addition: activeField.addition, text: $('comment-text').value }, 'Field comment saved.'); if (ok) $('comment-text').value = ''; });
$('mark-reviewed').addEventListener('click', () => mutate('/api/reviewed', { index: selected, reviewed: !session.records.find(r => r.index === selected).reviewed }, 'Workspace review marker updated; this is not formal approval.'));
$('undo').addEventListener('click', () => mutate('/api/undo', {}, 'Latest edit undone. Comments are preserved.'));
$('jump-highlight').addEventListener('click', () => {
  const frame = $('site-preview'), mark = frame.contentDocument?.querySelector('.review-highlight');
  if (!mark) return;
  if (frame.contentDocument.documentElement.scrollHeight > frame.clientHeight + 50) { mark.scrollIntoView({ block: 'center', behavior: 'smooth' }); frame.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
  const panel = document.querySelector('.review-main');
  panel.scrollTo({ top: panel.scrollTop + frame.getBoundingClientRect().top - panel.getBoundingClientRect().top + mark.getBoundingClientRect().top - 65, behavior: 'smooth' });
});
$('site-preview').addEventListener('load', preparePreview);
window.addEventListener('resize', resizePreview);
(async () => {
  try {
    updateSession(await api('/api/session'));
    selected = session.records.find(r => /App\. B, B1\.1$/.test(r.citation))?.index ?? session.records.find(r => r.status === 'active')?.index ?? 0;
    await loadCE(selected);
  } catch (error) { notify(`Could not open review: ${error.message}`, true); }
})();
