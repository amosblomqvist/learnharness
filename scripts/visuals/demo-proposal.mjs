/** Run with `node --import tsx scripts/visuals/demo-proposal.mjs`.
 * A loopback scripted provider exercises the REAL click → render → save flow.
 * Never reads user profiles or invokes a subscription provider. */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { lessons } from './demos/lessons.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const profile=await mkdtemp(path.join(tmpdir(),'lh-visual-proposal-'));
const output=path.join(root,'docs/assets/visualization-proposal');
await mkdir(output,{recursive:true});
process.env.LH_DATA_DIR=path.join(profile,'data');
process.env.LH_AUTH_FILE=path.join(profile,'auth.json');
process.env.LEARN_HOME=path.join(profile,'learn');
process.env.LH_IGNORE_ENV_KEYS='1';
// The app renderer finds only the explicitly installed local environment.
process.env.LH_VISUAL_PYTHON=path.join(root,'.visual-python/bin/python');
const calls=[];
const sources=new Map(await Promise.all(lessons.map(async lesson=>[lesson.id,await readFile(path.join(root,'scripts/visuals/demos',lesson.file),'utf8')])));
const fixture=createServer(async(req,res)=>{
 try {
  if(req.url==='/v1/models'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'scripted-visual-demo',object:'model'}]}));return;}
  if(req.url!=='/v1/chat/completions'||req.method!=='POST'){res.writeHead(404).end();return;}
  let bytes=0;const chunks=[];for await(const chunk of req){bytes+=chunk.length;if(bytes>32*1024*1024)throw Error('Fixture request too large');chunks.push(chunk);}
  const body=JSON.parse(Buffer.concat(chunks).toString());
  const text=JSON.stringify(body.messages);
  const lesson=lessons.find(l=>text.includes(l.description)||text.includes(l.text.split('\n')[0]));
  if(!lesson)throw Error('Request is not one of the documented demo lessons');
  const rendered=body.messages.some(m=>m.role==='tool');
  const name=rendered?'finish_visual':'render_visual';
  const args=rendered?{}:{renderer:lesson.renderer,source:sources.get(lesson.id)};
  calls.push({lesson:lesson.id,tool:name});
  console.log('Fixture request:',lesson.id,name);
  if(rendered && JSON.stringify(body.messages.filter(m=>m.role==='tool')).includes('Render failed:')) throw Error(JSON.stringify(body.messages.filter(m=>m.role==='tool')).slice(-2000));
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
  const frame=choices=>res.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:0,model:'scripted-visual-demo',choices})}\n\n`);
  frame([{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:`fixture_${calls.length}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]},finish_reason:null}]);
  frame([{index:0,delta:{},finish_reason:'tool_calls'}]);res.end('data: [DONE]\n\n');
 }catch(error){console.error('Demo provider:',error);if(!res.headersSent)res.writeHead(500);res.end();}
});
await new Promise(r=>fixture.listen(0,'127.0.0.1',r));
const baseUrl=`http://127.0.0.1:${fixture.address().port}/v1`;
const {persistCustomAuth}=await import('../../src/server/custom-provider-auth.ts');
const {writeSettings}=await import('../../src/store/settings.ts');
const {chatStore}=await import('../../src/store/chats.ts');
const {fauxAssistantMessage}=await import('@earendil-works/pi-ai');
const binding=randomBytes(16).toString('hex');
persistCustomAuth({version:1,id:binding,baseUrl,authMode:'keyless'},undefined);
const slot={model:{provider:'custom',id:'scripted-visual-demo'}};
writeSettings({version:1,general:{autoUpdate:false},models:{vision:slot,strong:slot,cheap:slot},customProvider:{baseUrl,authMode:'keyless',credentialBindingId:binding,models:[{id:'scripted-visual-demo',image:true,context:64000,maxTokens:8192}]}});
const chats=[];
for(const lesson of lessons){
 const chat=chatStore.createChat(`Demo · ${lesson.title}`);
 const text=`## ${lesson.title}\n\n${lesson.text}\n\n<visualize>${lesson.description}</visualize>`;
 chatStore.saveMessages(chat.id,[{...fauxAssistantMessage(text),id:`msg_${lesson.id}`}]);
 chats.push({...lesson,chatId:chat.id});
}
await writeFile(path.join(profile,'manifest.json'),JSON.stringify({profile,chats},null,2));
console.log('Isolated demo profile:',profile);
const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
const server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p',String(port)],{cwd:root,env:process.env,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});
let logs='';server.stdout.on('data',c=>logs+=c);server.stderr.on('data',c=>logs+=c);
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let browser,helper;
async function command(binary,args){const child=spawn(binary,args,{stdio:['ignore','ignore','pipe']});let errors='';child.stderr.on('data',c=>errors+=c);const [code]=await once(child,'exit');if(code!==0)throw Error(errors);}
try {
 for(let i=0;!logs.includes('Ready')&&i<200;i++){if(server.exitCode!==null)throw Error(logs);await delay(100);}assert.match(logs,/Ready/);
 const {browserServiceBinary,browserServiceSpawnEnv}=await import('../../src/agent/subagents/headless.ts');
 const {default:puppeteer}=await import('puppeteer-core');
 helper=spawn(browserServiceBinary(),[root,'--browser-service'],{env:browserServiceSpawnEnv(process.env),stdio:['ignore','pipe','pipe','ipc']});
 const cdp=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Browser helper startup timed out')),20000);helper.stdout.on('data',c=>{const m=String(c).match(/BROWSER_SERVICE_CDP (\d+)/);if(m){clearTimeout(timer);resolve(m[1]);}});});
 browser=await puppeteer.connect({browserURL:`http://127.0.0.1:${cdp}`});const page=(await browser.pages())[0];
 await page.setViewport({width:1280,height:1000});
 const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 for(const lesson of chats){
  await page.goto(`http://127.0.0.1:${port}/chat/${lesson.chatId}`,{waitUntil:'networkidle2'});await page.bringToFront();
  const button=`button[aria-label="Visualize: ${lesson.description}"]`;
  await page.waitForSelector(button);
  assert.equal(calls.filter(c=>c.lesson===lesson.id).length,0,'viewing the suggestion must not invoke a model');
  await page.screenshot({path:path.join(output,`${lesson.id}-suggestion.png`)});
  if(lesson.id==='derivative'){
   const p=await page.$eval('[data-source-message-id="msg_derivative"] p',e=>e.getBoundingClientRect().toJSON());
   await page.mouse.move(p.x+3,p.y+10);await page.mouse.down();await page.mouse.move(p.x+340,p.y+10,{steps:12});await page.mouse.up();
   await page.waitForSelector('button[aria-label="Create a visualization of selected text"]');
   await page.screenshot({path:path.join(output,'selection-toolbar.png')});
   await page.click('button[aria-label="Create a visualization of selected text"]');
  }else await page.click(button);
  const wait=lesson.renderer==='matplotlib'?'[data-selection-visual] img':'[data-selection-visual] video';
  await page.waitForFunction(()=>document.querySelector('[data-selection-visual] img, [data-selection-visual] video, [data-selection-visual] [role=alert]'),{timeout:180000});
  const error=await page.$eval('body',body=>body.querySelector('[data-selection-visual] [role=alert]')?.textContent);
  if(error)throw Error(`${lesson.id}: ${error}`);
  await page.waitForSelector(wait,{timeout:1000});
  if(lesson.renderer==='matplotlib')await page.waitForFunction(()=>document.querySelector('[data-selection-visual] img')?.naturalWidth>0);
  else {
   await page.waitForFunction(()=>{const v=document.querySelector('[data-selection-visual] video');return v?.readyState>=2 && v.seekable.length && v.seekable.end(0)>v.duration-.1;});
   // Exercise real seeking, then return to the start for the in-app playback capture.
   await page.$eval('video', async v=>{await new Promise(r=>{v.addEventListener('seeked',r,{once:true});v.currentTime=v.duration/2;});});
   assert.ok(await page.$eval('video',v=>Math.abs(v.currentTime-v.duration/2)<.05));
  }
  if(lesson.renderer==='matplotlib')await page.screenshot({path:path.join(output,`${lesson.id}-result.png`)});
  assert.equal(calls.filter(c=>c.lesson===lesson.id&&c.tool==='render_visual').length,1);
  assert.equal(calls.filter(c=>c.lesson===lesson.id&&c.tool==='finish_visual').length,1);
  const frames=path.join(profile,`${lesson.id}-frames`);await mkdir(frames);
  if(lesson.renderer==='manim'){
   const duration=await page.$eval('video',v=>v.duration);const fps=8;
   await page.$eval('video',async v=>{await new Promise(r=>{v.addEventListener('seeked',r,{once:true});v.currentTime=0;});await v.play();});
   const started=Date.now();
   for(let i=0;i<Math.ceil(duration*fps);i++){
    await delay(Math.max(0,started+i*1000/fps-Date.now()));
    await page.screenshot({path:path.join(frames,`${String(i).padStart(4,'0')}.png`)});
   }
   await page.waitForFunction(()=>document.querySelector('video')?.ended,{timeout:5000});
   assert.ok(await page.$eval('video',v=>v.currentTime>=v.duration-.1),'the animation must play through');
   await delay(500);
   await page.screenshot({path:path.join(output,`${lesson.id}-result.png`)});
  }else{
   for(let i=0;i<40;i++){const src=await readFile(path.join(output,i<12?'selection-toolbar.png':'derivative-result.png'));await writeFile(path.join(frames,`${String(i).padStart(4,'0')}.png`),src);}
  }
  await command('ffmpeg',['-y','-framerate','8','-i',path.join(frames,'%04d.png'),'-filter_complex','[0:v]scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer','-loop','0',path.join(output,`${lesson.id}.gif`)]);
  console.log('Captured',lesson.id);
 }
 assert.deepEqual(errors,[]);
 await writeFile(path.join(output,'capture-report.json'),JSON.stringify({scriptedProvider:true,subscriptionCalls:0,lessons:chats.map(({id,title,renderer})=>({id,title,renderer})),requests:calls,browserErrors:errors},null,2));
 console.log('PASS: five genuine local renders, zero calls before clicking, screenshots and in-app GIFs.');
}catch(error){ console.error(logs); throw error; }finally{
 await browser?.close();helper?.kill();
 try{if(process.platform==='win32')server.kill();else process.kill(-server.pid,'SIGTERM');}catch{}
 await delay(1000);try{if(process.platform==='win32')server.kill('SIGKILL');else process.kill(-server.pid,'SIGKILL');}catch{}
 fixture.closeAllConnections();await new Promise(r=>fixture.close(r));
}
