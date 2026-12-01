const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFile } = require('node:child_process');
const { mappedCard, instrument } = require('./preview-fields.cjs');

function createProduction(upstream) {
  const requireSite = createRequire(path.join(upstream, 'package.json'));
  const { Liquid } = requireSite('liquidjs');
  const { sourceText } = requireSite('./config/ceText.js');
  const { loadAuthorityCopy, authorityPresentation, withAuthorityPresentation } = requireSite('./config/ceAuthority.js');
  const liquid = new Liquid({ root: path.join(upstream, '_includes') });
  const sourceFs = liquid.options.fs;
  const reviewLiquid = new Liquid({ root: path.join(upstream, '_includes'), fs: {
    ...sourceFs,
    readFile: async file => instrument(await sourceFs.readFile(file)),
    readFileSync: file => instrument(sourceFs.readFileSync(file))
  } });
  for (const engine of [liquid, reviewLiquid]) {
    engine.registerFilter('ce_text', sourceText);
    engine.registerFilter('set_title', () => '');
    engine.registerTag('link', { render: () => '/' });
    engine.registerTag('opens_in_new_tab', { render: () => '' });
  }
  reviewLiquid.registerFilter('review_field', (value, pointer) => pointer ? `<span data-review-path="${pointer}">${value ?? ''}</span>` : value);
  const templatePath = path.join(upstream, 'pages/exclusion.html');
  const template = fs.readFileSync(templatePath, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
  const authority = loadAuthorityCopy();
  const assets = JSON.parse(fs.readFileSync(path.join(upstream, '_data/assetPaths.json'), 'utf8'));
  const css = assets['styles.css'];
  if (!css || !fs.existsSync(path.join(upstream, '_site', css))) throw new Error('The CE Explorer stylesheet is missing from ce-explorer/_site/assets');

  function project(doc, abbreviation = 'DOE') {
    return new Promise((resolve, reject) => {
      const child = execFile(process.env.REVIEW_PYTHON || (fs.existsSync(path.join(__dirname, '.venv/bin/python')) ? path.join(__dirname, '.venv/bin/python') : 'python3'), [path.join(__dirname, 'project.py'), upstream, abbreviation], { maxBuffer: 48 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) return reject(new Error(`Production validation failed to run: ${stderr || error.message}`));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Invalid projection result')); }
      });
      child.stdin.end(JSON.stringify(doc));
    });
  }

  async function render(card, review, base = '') {
    const engine = review ? reviewLiquid : liquid;
    const data = review ? mappedCard(card, review.source, review.index) : card;
    const html = await engine.parseAndRender(review ? instrument(template) : template, { exclusion: withAuthorityPresentation(data, authority), authority, authorityPresentation: authorityPresentation(authority) });
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${base}/site${css}"><style>body{margin:0;padding:26px 0;background:white}.usa-section{padding-top:20px}.grid-container{max-width:1100px}a{overflow-wrap:anywhere}
      .review-highlight{background:#fff0b3!important;outline:2px solid #d48a00;color:#183246!important;scroll-margin:80px}
      body.review-enabled [data-review-path]{outline:1px dashed #799b96;outline-offset:3px;cursor:pointer}
      .review-actions{display:none;font:12px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif!important;letter-spacing:normal;color:#183246;background:#eef5f3;border:1px solid #bdcec8;border-radius:4px;padding:3px 5px;margin:5px 4px;vertical-align:middle;white-space:normal}
      body.review-enabled .review-actions{display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap}
      .review-actions button{font:inherit!important;background:white;color:#175d8d;border:1px solid #9bb8b0;border-radius:3px;padding:3px 6px;cursor:pointer}.review-actions button:focus-visible{outline:3px solid #175d8d;outline-offset:2px}
      .review-empty{font-style:italic;font-size:14px;color:#627582}
    </style></head><body>${html}</body></html>`;
  }
  return { project, render, templatePath };
}

module.exports = { createProduction };
