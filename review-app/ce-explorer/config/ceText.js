// Source text never supplies markup. Only this renderer may emit <del> tags.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function sourceText(value, annotations, original) {
  // Liquid pre-escapes the input as a safe fallback for an older renderer that
  // has not registered this filter. The optional third argument is raw text;
  // it is always escaped again here, never treated as trusted HTML.
  const text = String((original === undefined ? value : original) ?? '');
  if (annotations === undefined) return escapeHtml(text);
  if (!Array.isArray(annotations) || annotations.length < 1 || annotations.length > 64) {
    throw new Error('Invalid source deletion annotations');
  }
  const points = Array.from(text); // Match Python Unicode code-point offsets.
  let end = 0;
  const parts = [];
  for (const span of annotations) {
    if (!span || typeof span !== 'object' || Array.isArray(span)
      || Object.keys(span).sort().join(',') !== 'end,start,text,type'
      || span.type !== 'deletion' || !Number.isInteger(span.start) || !Number.isInteger(span.end)
      || span.start < end || span.start < 0 || span.start >= span.end || span.end > points.length
      || typeof span.text !== 'string' || points.slice(span.start, span.end).join('') !== span.text) {
      throw new Error('Stale or malformed source deletion span');
    }
    parts.push(escapeHtml(points.slice(end, span.start).join('')));
    // Most screen readers do not announce <del>, so say it in hidden text.
    parts.push(`<span class="usa-sr-only">deleted text: </span><del>${escapeHtml(span.text)}</del><span class="usa-sr-only"> (end of deleted text)</span>`);
    end = span.end;
  }
  parts.push(escapeHtml(points.slice(end).join('')));
  return parts.join('');
}

function deletionNote(annotations) {
  if (annotations === undefined) return '';
  const words = annotations.map(span => `“${escapeHtml(span.text)}”`).join(', ');
  return `<p>Struck-through text is marked as deleted in the agency's source file: ${words}. These words appear in the original wording but are not part of this categorical exclusion as the agency publishes it.</p>`;
}

// Result cards show a short excerpt, so they get a one-line note; the detail
// page lists the deleted words.
function deletionNoteBrief(annotations) {
  if (annotations === undefined) return '';
  return '<p class="ce-deletion-note">Struck-through text is not part of this categorical exclusion as the agency publishes it.</p>';
}

module.exports = { escapeHtml, sourceText, deletionNote, deletionNoteBrief };
