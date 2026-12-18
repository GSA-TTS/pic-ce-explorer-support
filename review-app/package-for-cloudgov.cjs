// Build a folder ready for `cf push`: the app, the CE Explorer parts it uses,
// and the agency files listed in agencies.json. Prints the folder's path.
const fs = require('node:fs');
const path = require('node:path');

const app = __dirname;
const repo = path.resolve(app, '..');
const output = fs.mkdtempSync(path.join(fs.mkdirSync(path.join(app, 'output'), { recursive: true }) || path.join(app, 'output'), 'cloudgov-'));
const skip = new Set(['node_modules', '.local', '.venv', 'output', 'test', 'agencies', '__pycache__', '.DS_Store', '.gitignore', 'package-for-cloudgov.cjs']);
for (const item of fs.readdirSync(app)) {
  if (!skip.has(item)) fs.cpSync(path.join(app, item), path.join(output, item), { recursive: true, filter: source => !source.includes('__pycache__') });
}
for (const agency of JSON.parse(fs.readFileSync(path.join(app, 'agencies.json'), 'utf8'))) {
  const to = path.join(output, agency.source.file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(repo, agency.source.file), to);
}
// Every agency's published file: a department's review exports back into these.
fs.cpSync(path.join(repo, 'ce-data/agencies'), path.join(output, 'ce-data/agencies'), { recursive: true, filter: source => !source.endsWith('.DS_Store') });
console.log(output);
