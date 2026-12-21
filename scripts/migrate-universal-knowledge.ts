/** Explicit migration: no session is imported merely by launching LearnHarness. */
import fs from 'node:fs';
import path from 'node:path';
import { KnowledgeStore } from '@robertstrauss/learn-knowledge';
import { createUniversalGraphStore, captureSessionKnowledge } from '../src/store/universal-knowledge.ts';
import type { GraphStore } from '../src/core/ports.ts';
import type { ChatRecord } from '../src/core/contracts.ts';

export function migrateKnowledge({dataDir,origin,store,apply=false}:{dataDir:string;origin:string;store:KnowledgeStore;apply?:boolean}) {
  const graphDir=path.join(dataDir,'graph');
  const read=(file:string)=>{try{return fs.readFileSync(path.join(graphDir,file),'utf8');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return '';throw error;}};
  const stamp=read('format.json');if(stamp && JSON.parse(stamp).version!==1)throw new Error('Unsupported legacy graph version');
  const rows=(file:string)=>read(file).split('\n').filter(line=>line.trim()).map(line=>JSON.parse(line));
  const graph={nodes:rows('nodes.jsonl'),chains:rows('chains.jsonl'),coverage:rows('coverage.jsonl'),checkpoints:rows('sessions.jsonl')};
  const sources=JSON.parse(read('sources.json')||'{}');
  const chatDir=path.join(dataDir,'chats');
  const chats:ChatRecord[]=fs.existsSync(chatDir)?fs.readdirSync(chatDir).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(fs.readFileSync(path.join(chatDir,f),'utf8'))):[];
  if(chats.some(c=>!c.id||!Array.isArray(c.messages)))throw new Error('Invalid legacy session; nothing imported');
  const noop=()=>{};
  const local={readSources:()=>Object.values(sources),upsertSource:noop,appendSourceUsage:noop,deleteSources:()=>0,readPositions:()=>({}),writePositions:noop} as unknown as GraphStore;
  const adapter=createUniversalGraphStore({store:()=>store,origin:()=>origin,local,sourceName:id=>chats.find(c=>c.id===id)?.title??sources[id]?.filePath});
  const report={apply,chats:chats.length,nodes:graph.nodes.length,chains:graph.chains.length,evidence:0,origin};
  const preview=new Error('migration preview');
  try{store.transaction(()=>{
    for(const row of graph.nodes)adapter.appendNode(row);
    for(const row of graph.chains)adapter.appendChain(row);
    for(const row of graph.coverage)adapter.appendCoverage(row);
    for(const row of graph.checkpoints)adapter.appendCheckpoint(row);
    for(const chat of chats)report.evidence+=captureSessionKnowledge(chat,store,origin);
    if(!apply)throw preview;
  });}catch(error){if(error!==preview)throw error;}
  return report;
}
if(process.argv[1]?.endsWith('migrate-universal-knowledge.ts')) {
  const args=process.argv.slice(2), get=(flag:string)=>{const i=args.indexOf(flag);return i<0?undefined:args[i+1];};
  const dataDir=get('--from');
  if(!dataDir)throw new Error('Usage: npm run knowledge:migrate -- --from DATA_DIR [--apply]');
  const root=path.resolve(dataDir);
  const originFile=path.join(root,'knowledge-origin.json');
  const origin=fs.existsSync(originFile)?JSON.parse(fs.readFileSync(originFile,'utf8')).id:undefined;
  // Origin creation is explicit even for a preview: it provides a stable import identity.
  const {randomUUID}=await import('node:crypto');
  const identity=origin??`lh_${randomUUID()}`;
  if(!origin){fs.mkdirSync(root,{recursive:true});fs.writeFileSync(originFile,JSON.stringify({id:identity})+'\n',{flag:'wx',mode:0o600});}
  const store=new KnowledgeStore();
  try { console.log(JSON.stringify(migrateKnowledge({dataDir:root,origin:identity,store,apply:args.includes('--apply')}),null,2)); }
  finally {store.close();}
}
