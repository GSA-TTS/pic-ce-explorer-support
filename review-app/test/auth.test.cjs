const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { createAuthentication, createSignIn, SESSION_COOKIE, SESSION_MS } = require('../auth.cjs');

async function fixture(t, options = {}) {
  let time = 1000000;
  const config = { hosted:true, origin:'https://review.example', username:'doe', password:'test-only-password-long-enough' };
  const auth = createAuthentication(config, {csrfToken:'review-csrf-token',now:()=>time});
  const signIn = createSignIn([{config,auth}], {origin:config.origin,now:()=>time,...options});
  const server = http.createServer(async (req,res) => {
    try {
      const url = new URL(req.url,config.origin);
      if (await signIn.handle(req,res,url) || await auth.protect(req,res,url)) return;
      res.writeHead(200,{'Content-Type':'application/json'}); res.end('{"protected":true}');
    } catch (error) { res.writeHead(500); res.end(error.message); }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(route,options = {}) { return fetch(base+route,{redirect:'manual',...options}); }
  async function form() {
    const response = await request('/login');
    const html = await response.text();
    return {cookie:response.headers.getSetCookie()[0].split(';')[0],csrf:html.match(/name="csrf" value="([a-f0-9]+)"/)[1],html};
  }
  async function login(fields, extra = {}) {
    return request('/login',{method:'POST',headers:{Origin:config.origin,'Content-Type':'application/x-www-form-urlencoded',Cookie:fields.cookie,...extra.headers},body:new URLSearchParams({csrf:fields.csrf,username:config.username,password:config.password,...extra.fields})});
  }
  return {request,form,login,advance:ms=>{time+=ms;}};
}

test('anonymous pages redirect to web sign-in, APIs stay private, and Basic never triggers a popup', async t => {
  const f = await fixture(t);
  for (const route of ['/','/api/session','/api/export/review','/api/preview?ce=14']) {
    const response = await f.request(route,{headers:{Authorization:'Basic '+Buffer.from('doe:test-only-password-long-enough').toString('base64')}});
    assert.equal(response.status,route==='/'?303:401);
    assert.equal(response.headers.get('www-authenticate'),null);
    if (route==='/') assert.equal(response.headers.get('location'),'/login');
    await response.text();
  }
  const login = await f.form();
  assert.match(login.html,/type="password"/);
  assert.match(login.html,/autocomplete="current-password"/);
  assert.ok(!login.html.includes('test-only-password-long-enough'));
  assert.equal((await f.request('/login.css')).status,200);
});

test('valid form credentials set a secure session; sign-out revokes it server-side', async t => {
  const f = await fixture(t);
  const response = await f.login(await f.form());
  assert.equal(response.status,303);
  assert.equal(response.headers.get('location'),'/');
  const setCookie = response.headers.getSetCookie().find(c=>c.startsWith(SESSION_COOKIE+'='));
  for (const attribute of ['Secure','HttpOnly','SameSite=Lax','Path=/','Max-Age=28800']) assert.ok(setCookie.includes(attribute),attribute);
  const cookie = setCookie.split(';')[0];
  assert.equal((await f.request('/api/session',{headers:{Cookie:cookie}})).status,200);
  assert.equal((await f.request('/login',{headers:{Cookie:cookie}})).headers.get('location'),'/','a signed-in browser skips the sign-in page');
  const blocked = await f.request('/logout',{method:'POST',headers:{Cookie:cookie,Origin:'https://untrusted.example','X-Review-Token':'review-csrf-token'}});
  assert.equal(blocked.status,403);
  const logout = await f.request('/logout',{method:'POST',headers:{Cookie:cookie,Origin:'https://review.example','X-Review-Token':'review-csrf-token'}});
  assert.equal(logout.status,303);
  assert.equal(logout.headers.get('location'),'/login');
  assert.match(logout.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal((await f.request('/api/session',{headers:{Cookie:cookie}})).status,401,'replaying the old cookie does not restore access');
});

test('bad credentials and missing, reused, malformed, expired or cross-origin login tokens fail closed', async t => {
  const f = await fixture(t);
  const first = await f.form();
  const wrong = await f.login(first,{fields:{password:'wrong'}});
  assert.equal(wrong.status,401);
  assert.equal(wrong.headers.get('www-authenticate'),null);
  assert.match(await wrong.text(),/username or password is incorrect/);
  assert.equal((await f.login(first)).status,403,'login nonce cannot be replayed');
  assert.equal((await f.login(await f.form(),{fields:{username:' DOE '}})).status,303,'usernames ignore case and spaces');
  assert.equal((await f.login(await f.form(),{fields:{username:'nobody'}})).status,401);
  assert.equal((await f.login(await f.form(),{fields:{csrf:'é'.repeat(64)}})).status,403);
  assert.equal((await f.login(await f.form(),{fields:{csrf:''}})).status,403);
  assert.equal((await f.login(await f.form(),{headers:{Origin:'https://untrusted.example'}})).status,403);
  const expired = await f.form(); f.advance(11*60*1000);
  assert.equal((await f.login(expired)).status,403);
});

test('sessions expire after eight hours and login attempts are rate-limited', async t => {
  const f = await fixture(t);
  const response = await f.login(await f.form());
  const cookie = response.headers.getSetCookie().find(c=>c.startsWith(SESSION_COOKIE+'=')).split(';')[0];
  f.advance(SESSION_MS+1);
  assert.equal((await f.request('/api/session',{headers:{Cookie:cookie}})).status,401);
  const limited = await fixture(t,{attemptLimit:1});
  await limited.login(await limited.form(),{fields:{password:'wrong'}});
  const blocked = await limited.login(await limited.form());
  assert.equal(blocked.status,429);
  assert.equal(blocked.headers.get('retry-after'),'60');
  limited.advance(60001);
  assert.equal((await limited.login(await limited.form())).status,303);
});
