const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHash } = require('node:crypto');

test('local API: shared review, atomic validation, exports, concurrency, undo and restart persistence', async t => {
  const root = path.resolve(__dirname, '..');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'doe-review-api-'));
  let base, home;
  const source = path.resolve(root, '../ce-data/agencies/DOE/source.json');
  const digest = () => createHash('sha256').update(fs.readFileSync(source)).digest('hex');
  const originalDigest = digest();
  let child, session;
  async function launch() {
    child = spawn(process.execPath, ['server.cjs'], { cwd: root, env: { ...process.env, REVIEW_DATA_DIR: data, REVIEW_PORT: '0', REVIEW_AGENCIES: 'doe,epa' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; child.stdout.on('data', b => output += b); child.stderr.on('data', b => output += b);
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(output);
      const ready = output.match(/Content review: (http:\/\/127\.0\.0\.1:\d+)/);
      if (ready) try { home = ready[1]; base = home + '/doe'; const response = await fetch(base+'/api/session'); if (response.ok) { session = await response.json(); return; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Review server did not start: '+output);
  }
  async function stop() { if (child?.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; } }
  t.after(async () => { await stop(); fs.rmSync(data, { recursive: true, force: true }); });
  async function get(url) { const response = await fetch(base+url); assert.equal(response.status, 200); return response.json(); }
  async function post(url, body, expected = 200) {
    const response = await fetch(base+url, { method:'POST', headers:{'Content-Type':'application/json','X-Review-Token':session.token}, body:JSON.stringify({revision:session.revision,author:'API test reviewer',...body}) });
    const value = await response.json(); assert.equal(response.status,expected,JSON.stringify(value)); if(response.ok) session = value; return value;
  }
  await launch();
  const contentScript = await fetch(base+'/content-fields.js');
  assert.equal(contentScript.status,200);
  assert.match(contentScript.headers.get('content-type'), /javascript/);
  assert.match(await contentScript.text(), /ReviewContent/);
  assert.equal(session.records.length,132);
  const original = await get('/api/source');
  assert.equal(original.schema_version, '1.2');
  const l14 = session.records.find(r => r.citation.endsWith(', L14')).index;
  const l14Field = (await get('/api/fields?ce='+l14)).fields.find(f => f.label === 'ce_core');
  assert.equal(l14Field.sourceDeletions[0].text, 'Coast Guard');
  const badMark = await post('/api/field', {path:l14Field.path,value:l14Field.value.replace('Coast Guard', 'Changed words')}, 422);
  assert.match(badMark.error, /source deletion mark/);
  assert.deepEqual(await get('/api/source'), original);
  const markedPreview = await (await fetch(base+'/api/preview?ce='+l14+'&review=1')).text();
  assert.equal((markedPreview.match(/<del>Coast Guard<\/del>/g) || []).length, 2);
  const index = session.records.find(r => r.status === 'active').index;
  const fields = (await get('/api/fields?ce='+index)).fields;
  const shared = fields.find(f => f.label === 'circumstance_text');
  assert.equal(shared.affected.length,118);
  await post('/api/comment',{path:shared.path,text:'Please verify this shared requirement.'});
  const other = shared.affected.find(i => i !== index);
  const otherField = (await get('/api/fields?ce='+other)).fields.find(f => f.key === shared.key);
  assert.equal(otherField.comments.length,1);
  assert.equal(session.records.filter(r => r.comments > 0).length,118);
  await post('/api/field',{path:shared.path,value:shared.value+' REVIEW TEST.'},400);
  assert.deepEqual(await get('/api/source'),original);
  await post('/api/field',{path:shared.path,value:shared.value+' REVIEW TEST.',confirmed:true});
  assert.equal(session.history.at(-1).changedFields,118);
  assert.equal(session.records.filter(r => r.changed).length,118);
  const preview = await (await fetch(base+'/api/preview?ce='+other)).text();
  assert.ok(preview.includes('REVIEW TEST.') && preview.includes('Extraordinary circumstances'));
  const beforeInvalid = await get('/api/source');
  const url = fields.find(f => f.label === 'url');
  await post('/api/field',{path:url.path,value:'javascript:alert(1)',confirmed:true},422);
  assert.deepEqual(await get('/api/source'),beforeInvalid);
  await post('/api/comment',{path:shared.path,text:'stale',revision:0},409);
  const forbidden = await fetch(base+'/api/comment',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(forbidden.status,403);
  const foreignOrigin = await fetch(base+'/api/comment',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':session.token,Origin:'https://untrusted.example'},body:'{}'});
  assert.equal(foreignOrigin.status,403);
  const feedback = await get('/api/export/review');
  assert.deepEqual(feedback.original,original); assert.equal(feedback.comments.length,1);
  assert.deepEqual(await get('/api/export/source'),beforeInvalid);
  await post('/api/undo',{});
  assert.deepEqual(await get('/api/source'),original); assert.equal(session.comments.length,1);
  await post('/api/resolve',{id:session.comments[0].id,resolved:true});
  await post('/api/reviewed',{index,reviewed:true});
  const revision = session.revision;
  await stop(); await launch();
  assert.equal(session.revision,revision); assert.equal(session.comments[0].resolved,true);
  assert.equal(session.records.find(r => r.index === index).reviewed,true);
  assert.deepEqual(await get('/api/source'),original);
  assert.equal(digest(),originalDigest);
  const payload = JSON.stringify({revision:session.revision,author:'Concurrent reviewer',path:shared.path,text:'One concurrent update should win.'});
  const concurrent = await Promise.all([0,1].map(() => fetch(base+'/api/comment',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':session.token},body:payload})));
  assert.deepEqual(concurrent.map(r => r.status).sort(),[200,409]);
  assert.equal((await get('/api/session')).comments.length,2);
  session = await get('/api/session');
  const options = (await get('/api/fields?ce='+index)).additions;
  const addition = options.find(f => f.addition.kind === 'condition' && f.addition.scope === 'active');
  assert.equal(addition.affected.length,118);
  await post('/api/comment',{path:addition.path,addition:addition.addition,text:'A new condition is needed here.'});
  await post('/api/add',{addition:addition.addition,value:'API shared addition.'},400);
  await post('/api/add',{addition:addition.addition,value:'API shared addition.',confirmed:true});
  const added = (await get('/api/fields?ce='+other)).fields.find(f => f.value === 'API shared addition.');
  assert.equal(added.affected.length,118);
  assert.equal(added.comments.length,1,'comment before insertion follows the new shared field');
  const annotated = await (await fetch(base+'/api/preview?ce='+other+'&review=1')).text();
  assert.ok(annotated.includes(`data-review-path="${added.path}"`));
  assert.ok(annotated.includes('API shared addition.'));
  await post('/api/field',{path:added.path,value:'API shared addition revised.',confirmed:true});
  await post('/api/undo',{});
  await stop(); await launch();
  assert.equal((await get('/api/fields?ce='+other)).fields.find(f => f.value === 'API shared addition.').comments.length,1);
  await post('/api/undo',{});
  assert.deepEqual(await get('/api/source'),original);
  assert.equal((await get('/api/fields?ce='+index)).additions.find(f => f.key === addition.key).comments.length,1,'comments survive undo');
  const before = session.revision;
  await post('/api/add',{addition:{index,kind:'__proto__'},value:'unsafe'},400);
  assert.equal(session.revision,before);
  assert.equal(digest(),originalDigest);

  // EPA is a separate workspace: its own records, revision and saved review.
  const epa = await (await fetch(home+'/epa/api/session')).json();
  assert.equal(epa.agency.abbreviation,'EPA');
  assert.equal(epa.records.length,22);
  assert.equal(epa.revision,0,'DOE activity does not touch EPA');
  assert.equal(epa.comments.length,0);
  assert.equal((await (await fetch(home+'/epa/api/source')).json()).agency.abbreviation,'EPA');
  assert.ok(fs.existsSync(path.join(data,'review.json')),'DOE keeps its original local file');
  assert.ok(fs.existsSync(path.join(data,'epa','review.json')));
  const chooser = await (await fetch(home+'/')).text();
  assert.match(chooser,/href="\/doe\/"/); assert.match(chooser,/href="\/epa\/"/);
});
