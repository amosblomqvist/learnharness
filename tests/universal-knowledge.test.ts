import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {KnowledgeStore,knowledgeTools} from '@robertstrauss/learn-knowledge';
import {createUniversalGraphStore,captureSessionKnowledge} from '../src/store/universal-knowledge.ts';
import {getGraph,mergeFindings} from '../src/core/graph.ts';
import {deleteSourcesTraces} from '../src/core/graph-deletion.ts';
import {migrateKnowledge} from '../scripts/migrate-universal-knowledge.ts';
import {fauxAssistantMessage} from '@earendil-works/pi-ai';
import type {GraphStore} from '../src/core/ports.ts';
import type {ChatRecord} from '../src/core/contracts.ts';
const at='2026-01-01T00:00:00.000Z';
const local={readSources:()=>[],upsertSource(){},deleteSources:()=>0,appendSourceUsage(){},readPositions:()=>({}),writePositions(){}} as unknown as GraphStore;
function fixture(t:TestContext){const home=fs.mkdtempSync(path.join(os.tmpdir(),'lh-universal-test-'));const s=new KnowledgeStore({home});t.after(()=>{s.close();fs.rmSync(home,{recursive:true,force:true});});const graph=createUniversalGraphStore({store:()=>s,origin:()=> 'lh_test',local});return{s,graph,home};}
test('Pi and LearnHarness share proposition IDs, chains and source provenance',async t=>{
 const{s,graph}=fixture(t);const source=s.registerSource({app:'learn',origin:'pi',externalId:'p1',label:'Pi lesson'});
 const tools=knowledgeTools(s,{source,assessor:'offline'});const writer=tools.find(t=>t.name==='record_knowledge')!;
 const a=JSON.parse((await writer.execute('a',{kind:'proposition',name:'A',statement:'A is true'})).content[0]!.text);
 const b=JSON.parse((await writer.execute('b',{kind:'proposition',name:'B',statement:'B follows A'})).content[0]!.text);
 await writer.execute('c',{kind:'chain',premises:[a.id],conclusion:b.id});
 assert.equal(getGraph(graph).nodes.length,2);assert.equal(graph.readSources()[0]!.filePath,'Pi lesson');
 graph.appendNode({id:'n_lh',name:'LH',statement:'A local proposition',aliases:[],createdAt:at,provenance:[{chatId:'chat_local',messageId:'m'}]});
 assert.equal(s.graphRead('nodes').length,3);assert.equal(graph.readNodes().find(n=>n.id==='n_lh')!.provenance[0]!.chatId,'chat_local');
 assert.notEqual(s.graphRead('nodes').find(n=>n.id==='n_lh')!.provenance[0]!.chatId,'chat_local');
});
test('namespaced sessions cannot collide between LearnHarness profiles',t=>{
 const{s,graph}=fixture(t);const second=createUniversalGraphStore({store:()=>s,origin:()=> 'lh_other',local});
 for(const [g,id]of [[graph,'n_a'],[second,'n_b']] as const)g.appendNode({id,name:id,statement:id,aliases:[],createdAt:at,provenance:[{chatId:'chat_same',messageId:'m'}]});
 assert.equal(s.list('source').length,2);deleteSourcesTraces(graph,new Set(['chat_same']),'delete-nodes');assert.deepEqual(s.graphRead('nodes').map(n=>n.id),['n_b']);
});
test('extraction commits graph and coverage atomically, refuses a stale identity audit',t=>{
 const{s,graph}=fixture(t);const expected=graph.revision!();
 const findings={propositions:[{id:'p',name:'P',statement:'P',aliases:[]}],chains:[]};
 const deps={graphStore:graph,chatStore:{} as any};
 mergeFindings('chat_test',findings,{links:[]},deps,{foldedAt:at,expectedGraphRevision:expected,coverage:[{chatId:'chat_test',fp:'fingerprint',tokens:10,foldedAt:at}]});
 assert.equal(graph.readCoverage().length,1);const before=s.export();
 assert.throws(()=>mergeFindings('chat_test',findings,{links:[]},deps,{foldedAt:at,expectedGraphRevision:expected}),/changed/);
 assert.deepEqual(s.export(),before);
});
test('saved learner reasoning is captured without treating tutor text as demonstrated understanding',t=>{
 const{s}=fixture(t);const chat={id:'chat_test',title:'Lesson',createdAt:at,updatedAt:at,messages:[{id:'u',role:'user',content:[{type:'text',text:'I think the rate is constant'}],timestamp:Date.parse(at)},{...fauxAssistantMessage('Here is the correct derivation'),id:'a'}]} as ChatRecord;
 captureSessionKnowledge(chat,s,'lh_test');captureSessionKnowledge(chat,s,'lh_test');
 assert.equal(s.list('evidence').length,2);assert.equal(s.list('assessment').length,0);assert.ok(s.list('evidence').some(e=>e.kind==='learner_text'));
});
test('legacy migration is explicit, previewable, atomic and repeatable',t=>{
 const{s,home}=fixture(t);const dir=path.join(home,'legacy');fs.mkdirSync(path.join(dir,'graph'),{recursive:true});
 fs.writeFileSync(path.join(dir,'graph','nodes.jsonl'),JSON.stringify({id:'n_old',name:'Old',statement:'An existing proposition',aliases:[],createdAt:at,provenance:[{chatId:'chat_old',messageId:''}]})+'\n');
 const preview=migrateKnowledge({dataDir:dir,origin:'lh_legacy',store:s});assert.equal(preview.nodes,1);assert.equal(s.graphRead('nodes').length,0);
 migrateKnowledge({dataDir:dir,origin:'lh_legacy',store:s,apply:true});migrateKnowledge({dataDir:dir,origin:'lh_legacy',store:s,apply:true});assert.equal(s.graphRead('nodes').length,1);
 fs.writeFileSync(path.join(dir,'graph','chains.jsonl'),JSON.stringify({id:'arg_bad',premises:['missing'],conclusion:'n_old',createdAt:at,provenance:[{chatId:'chat_old',messageId:''}]})+'\n');
 const before=s.export();assert.throws(()=>migrateKnowledge({dataDir:dir,origin:'lh_legacy',store:s,apply:true}),/Unknown proposition/);assert.deepEqual(s.export(),before);
});
