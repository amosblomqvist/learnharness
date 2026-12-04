const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const nacl = require('tweetnacl');
const { WebSocket } = require('ws');
const { createMobileGateway, allowedRequest } = require('../electron/mobile/gateway.cjs');
const { channel, bytes } = require('../electron/mobile/protocol.cjs');
const { testLaunch } = require('../electron/mobile/test-launch.cjs');
async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'lh-mobile-'));
  const requests=[];
  const backend = http.createServer(async(req,res) => {
    let body=''; for await(const chunk of req) body += chunk;
    requests.push({url:req.url,header:req.headers['x-learnharness-desktop'],body});
    res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify({chats:[{id:'chat-1'}]}));
  });
  backend.listen(0,'127.0.0.1'); await once(backend,'listening');
  let clock=Date.now();
  const options={directory,backendOrigin:`http://127.0.0.1:${backend.address().port}`,desktopSecret:'a'.repeat(64),networkAddresses:()=>[{name:'test',address:'127.0.0.1',kind:'lan'}],now:()=>clock};
  const gateway=createMobileGateway(options);
  t.after(async()=>{await gateway.close();await new Promise(r=>backend.close(r));fs.rmSync(directory,{recursive:true,force:true});});
  return {gateway,requests,directory,options,advance:()=>{clock+=11*60*1000;}};
}
const offerOf = pair => JSON.parse(Buffer.from(new URL(pair.url).searchParams.get('code'),'base64url').toString());
async function connect(offer, native = false) {
  const ws = new WebSocket(offer.endpoint, native ? {origin:'learnharness://mobile'} : undefined);
  const queue=[];const waiters=[];
  ws.on('message',raw=>{const value=JSON.parse(raw.toString());if(waiters.length)waiters.shift()(value);else queue.push(value);});
  const next=()=>queue.length?Promise.resolve(queue.shift()):new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('response timeout')),3000);waiters.push(v=>{clearTimeout(timer);resolve(v);});});
  await once(ws,'open');
  const kp=nacl.box.keyPair(),nonce=randomBytes(32);
  ws.send(JSON.stringify({type:'hello',publicKey:Buffer.from(kp.publicKey).toString('base64'),nonce:nonce.toString('base64')}));
  const ready=await next();
  const crypto=channel(kp.secretKey,bytes(offer.publicKey,32),nonce,bytes(ready.nonce,32),false);
  return {ws,crypto,send:v=>ws.send(crypto.seal(v)),next:async()=>crypto.open(await next()),closed:()=>once(ws,'close')};
}
test('pairing, scoped encrypted proxy, persisted hashed credentials, reconnect and immediate revoke',async t=>{
  const f=await fixture(t); const offer=offerOf(await f.gateway.createPairing());
  const c=await connect(offer);t.after(()=>c.ws.terminate());c.send({type:'pair',ticket:offer.ticket,name:'Test phone'});
  const paired=await c.next();assert.equal(paired.type,'paired');assert.equal(f.gateway.status().devices.length,1);
  c.send({type:'request',id:'one',method:'GET',path:'/api/mobile/chats'});
  assert.deepEqual((await c.next()).body,{chats:[{id:'chat-1'}]});assert.equal(f.requests[0].header,'a'.repeat(64));
  c.send({type:'request',id:'two',method:'GET',path:'/api/settings'});assert.equal((await c.next()).status,403);assert.equal(f.requests.length,1);
  const disk=fs.readFileSync(path.join(f.directory,'mobile-devices.json'),'utf8');assert.ok(!disk.includes(paired.token));assert.ok(!disk.includes(offer.ticket));
  const c2=await connect(offer);t.after(()=>c2.ws.terminate());c2.send({type:'auth',token:paired.token});assert.equal((await c2.next()).type,'authenticated');
  const close1=c.closed(),close2=c2.closed();f.gateway.revoke(paired.deviceId);await Promise.all([close1,close2]);assert.equal(f.gateway.status().devices.length,0);
});
test('ticket is single use; stale code and plaintext/counter replay rejected',async t=>{
  const f=await fixture(t);const offer=offerOf(await f.gateway.createPairing());
  const a=await connect(offer);t.after(()=>a.ws.terminate());a.send({type:'pair',ticket:offer.ticket});assert.equal((await a.next()).type,'paired');
  const b=await connect(offer);t.after(()=>b.ws.terminate());b.send({type:'pair',ticket:offer.ticket});assert.equal((await b.next()).type,'error');
  const frame=a.crypto.seal({type:'request',id:'req',method:'GET',path:'/api/mobile/chats'});a.ws.send(frame);assert.equal((await a.next()).status,200);a.ws.send(frame);assert.equal((await a.next()).type,'error');
  const stale=offerOf(await f.gateway.createPairing());f.advance();const c=await connect(stale);t.after(()=>c.ws.terminate());c.send({type:'pair',ticket:stale.ticket});assert.equal((await c.next()).type,'error');
});
test('disable disconnects phones and restart preserves revoked and enabled state',async t=>{
  const f=await fixture(t);const offer=offerOf(await f.gateway.createPairing());const c=await connect(offer);t.after(()=>c.ws.terminate());c.send({type:'pair',ticket:offer.ticket});const paired=await c.next();const closed=c.closed();await f.gateway.stop();await closed;
  const restored=createMobileGateway(f.options);t.after(()=>restored.close());await restored.restore();assert.equal(restored.status().enabled,false);assert.equal(restored.status().devices[0].id,paired.deviceId);
});
test('URL allowlist rejects traversal, alternate methods, query and external origin',()=>{
  for(const path of ['/api/settings','/api/mobile/chats/../settings','/api/mobile/chats/%2e%2e','https://bad/api/mobile/chats','/api/mobile/chats?token=x','/api/mobile/chats/id/stream'])assert.equal(allowedRequest('GET',path),false);
  assert.equal(allowedRequest('DELETE','/api/mobile/chats'),false);assert.equal(allowedRequest('POST','/api/mobile/chats/chat_1'),true);
});
test('test launch requires paired absolute overrides and rejects live profile aliases',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lh-mobile-launch-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const live=path.join(dir,'live');fs.mkdirSync(live);const entry=path.join(dir,'server.js');fs.writeFileSync(entry,'');
  assert.equal(testLaunch({},live),null);assert.throws(()=>testLaunch({LH_TEST_PROFILE:path.join(dir,'test')},live));
  assert.throws(()=>testLaunch({LH_TEST_PROFILE:live,LH_TEST_SERVER_ENTRY:entry},live));
  const alias=path.join(dir,'alias');fs.symlinkSync(live,alias);assert.throws(()=>testLaunch({LH_TEST_PROFILE:alias,LH_TEST_SERVER_ENTRY:entry},live));
  assert.equal(testLaunch({LH_TEST_PROFILE:path.join(dir,'test'),LH_TEST_SERVER_ENTRY:entry},live).entry,fs.realpathSync(entry));
});
test('rotating offers invalidates old QR; wrong identity, missing authentication and bad tokens cannot proxy',async t=>{
  const f=await fixture(t);const old=offerOf(await f.gateway.createPairing());const fresh=offerOf(await f.gateway.createPairing());
  const stale=await connect(old);t.after(()=>stale.ws.terminate());stale.send({type:'pair',ticket:old.ticket});assert.equal((await stale.next()).type,'error');
  const missing=await connect(fresh);t.after(()=>missing.ws.terminate());missing.send({type:'request',id:'x',method:'GET',path:'/api/mobile/chats'});assert.equal((await missing.next()).type,'error');
  const wrong=await connect(fresh);t.after(()=>wrong.ws.terminate());wrong.send({type:'auth',token:'wrong'});assert.equal((await wrong.next()).type,'error');
  assert.equal(f.requests.length,0);
  const counterfeit={...fresh,publicKey:Buffer.from(nacl.box.keyPair().publicKey).toString('base64')};
  const pin=await connect(counterfeit);t.after(()=>pin.ws.terminate());pin.send({type:'pair',ticket:fresh.ticket});await assert.rejects(pin.next());assert.equal(f.gateway.status().devices.length,0);
});
test('key agreement rejects low-order keys; direction separation and changed nonce fail authentication',()=>{
  const key=nacl.box.keyPair();assert.throws(()=>channel(key.secretKey,new Uint8Array(32),randomBytes(32),randomBytes(32)));
  const peer=nacl.box.keyPair(),c=randomBytes(32),s=randomBytes(32);
  const server=channel(key.secretKey,peer.publicKey,c,s,true);const client=channel(peer.secretKey,key.publicKey,c,s,false);
  const frame=JSON.parse(client.seal({type:'auth',token:'secret'}));assert.deepEqual(server.open(frame),{type:'auth',token:'secret'});
  assert.throws(()=>client.open(frame));
  assert.throws(()=>channel(key.secretKey,peer.publicKey,c,randomBytes(32),true).open(frame));
});
test('runtime restart preserves identity, listener port and token authentication',async t=>{
  const f=await fixture(t);const offer=offerOf(await f.gateway.createPairing());const c=await connect(offer);t.after(()=>c.ws.terminate());c.send({type:'pair',ticket:offer.ticket});const paired=await c.next();await f.gateway.close();
  const restarted=createMobileGateway(f.options);t.after(()=>restarted.close());await restarted.restore();
  const again=await connect(offer);t.after(()=>again.ws.terminate());again.send({type:'auth',token:paired.token});assert.equal((await again.next()).deviceId,paired.deviceId);
});
test('browser origins cannot upgrade; external backend URL or missing capability is refused',async t=>{
  const f=await fixture(t);const offer=offerOf(await f.gateway.createPairing());
  const ws=new WebSocket(offer.endpoint,{origin:'https://attacker.invalid'});t.after(()=>ws.terminate());
  const error=await once(ws,'error');assert.ok(error[0]);assert.equal(f.requests.length,0);
  assert.throws(()=>createMobileGateway({...f.options,backendOrigin:'https://example.com'}));assert.throws(()=>createMobileGateway({...f.options,desktopSecret:''}));
});

test('explicit React Native Origin supports authenticated native clients',async t=>{
  const f=await fixture(t);const offer=offerOf(await f.gateway.createPairing());const client=await connect(offer,true);t.after(()=>client.ws.terminate());client.send({type:'pair',ticket:offer.ticket});assert.equal((await client.next()).type,'paired');
});
