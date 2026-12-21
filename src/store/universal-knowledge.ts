import fs from 'node:fs';
import path from 'node:path';
import { KnowledgeStore, knowledgeTools, stableId, KNOWLEDGE_INSTRUCTIONS, type Source } from '@robertstrauss/learn-knowledge';
import type { GraphStore } from '../core/ports.ts';
import type { ChatRecord, NotesSource } from '../core/contracts.ts';
import { projectSessionEvidence } from '../core/session-evidence.ts';
import { PATHS } from '../../config.ts';
import { writeFileAtomicSync } from './atomic-write.ts';
import { randomUUID } from 'node:crypto';
export { KNOWLEDGE_INSTRUCTIONS };
// Legacy adapter tests explicitly own JSONL fixtures. Integration tests construct the shared adapter.
export const sharedKnowledgeEnabled = () => process.env.NODE_ENV !== 'test' || !!process.env.LEARN_HOME;
let singleton: KnowledgeStore | undefined;
export const knowledgeStore = () => singleton ??= new KnowledgeStore();
let originId: string | undefined;
export function knowledgeOrigin(): string {
  if(originId) return originId;
  const file=path.join(PATHS.data,'knowledge-origin.json');
  try {
    const value=JSON.parse(fs.readFileSync(file,'utf8'));
    if(typeof value.id!=='string'||!/^lh_[a-zA-Z0-9-]+$/.test(value.id))throw new Error('Invalid knowledge origin identity');
    return originId=value.id;
  } catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  fs.mkdirSync(PATHS.data,{recursive:true});
  const id=`lh_${randomUUID()}`;
  try{fs.writeFileSync(file,JSON.stringify({id})+'\n',{flag:'wx',mode:0o600});}
  catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')return knowledgeOrigin();throw error;}
  return originId=id;
}
export function sessionKnowledgeSource(record: Pick<ChatRecord,'id'|'title'>, store=knowledgeStore(), origin=knowledgeOrigin()): Source {
  return store.registerSource({app:'learnharness',origin,externalId:record.id,label:record.title||record.id});
}
export function captureSessionKnowledge(record: ChatRecord, store=knowledgeStore(), origin=knowledgeOrigin()): number {
  const projection=projectSessionEvidence(record);
  if(!projection)throw new Error('Session cannot be safely projected into learning evidence');
  return store.transaction(()=>{
    const source=sessionKnowledgeSource(record,store,origin);
    const first=projection.events.find(e=>e.kind==='learner_text')?.messageId??record.id;
    const sessionId=stableId('session',`${origin}:${first}`);
    let count=0;
    for(const event of projection.events) {
      const text=[event.text,event.thinking,event.readingThinking,event.otherText,...(event.choices??[]).map(c=>c.label)].filter(Boolean).join('\n').trim();
      if(!text && !event.dontKnow)continue;
      const task=event.pose??event;
      const eventId=`${event.messageId}:${event.partIndex}:${event.kind}`;
      const body=text||"I don't know";
      for(let offset=0;offset<body.length;offset+=30000){
        store.capture({sourceId:source.id,eventId:`${eventId}:${offset}`,sessionId,taskId:stableId('task',`${sessionId}:${task.messageId}:${task.partIndex}`),
          ...(event.atMs!==null?{observedAt:new Date(event.atMs).toISOString()}:{}),kind:event.kind,text:body.slice(offset,offset+30000),context:[event.context].filter((v):v is string=>!!v),
          assistance:'unknown',assessmentContext:'unknown',outcome:event.dontKnow?'dont_know':typeof event.correct==='boolean'?(event.correct?'correct':'incorrect'):'unscored'});count++;
      }
    }
    return count;
  });
}
export function learningToolsForSession(record: ChatRecord, assessor: string) {
  captureSessionKnowledge(record);
  const tools=knowledgeTools(knowledgeStore(),{source:sessionKnowledgeSource(record),assessor});
  // LearnHarness's existing extraction pipeline remains the subject-graph writer.
  return tools.filter(tool=>tool.name!=='record_knowledge');
}
/** Reversible adapter: legacy presentation files stay application-local; subject data is shared. */
export function createUniversalGraphStore(options:{store:()=>KnowledgeStore;origin:()=>string;local:GraphStore;sourceName?:(id:string)=>string|undefined}): GraphStore {
  const {store,origin,local}=options;
  const source=(id:string)=>{
    const known=store().get('source',id);
    if(known)return known as Source;
    return store().registerSource({app:'learnharness',origin:origin(),externalId:id,label:options.sourceName?.(id)??id,kind:id.startsWith('src_')?'notes':'session'});
  };
  const outward=(id:string)=>{const s=store().get('source',id);return s?.app==='learnharness'&&s.origin===origin()?s.externalId:id;};
  const inward=(row:any)=>({...row,...(row.provenance?{provenance:row.provenance.map((p:any)=>({...p,chatId:source(p.chatId).id}))}:{}),...(row.chatId?{chatId:source(row.chatId).id}:{})});
  const outwardRow=(row:any)=>({...row,...(row.provenance?{provenance:row.provenance.map((p:any)=>({...p,chatId:outward(p.chatId)}))}:{}),...(row.chatId?{chatId:outward(row.chatId)}:{})});
  let revision: number | undefined;
  const read=(kind:string)=>{revision=store().revision(true);return store().graphRead(kind).map(outwardRow);};
  return {
    transaction: (fn,expected)=>store().transaction(fn,expected), revision:()=>store().revision(true),
    appendNode:row=>store().graphAppend('nodes',inward(row)), readNodes:()=>read('nodes'),
    appendChain:row=>store().graphAppend('chains',inward(row)), readChains:()=>read('chains'),
    appendCoverage:row=>store().graphAppend('coverage',inward(row)), readCoverage:()=>read('coverage'),
    appendCheckpoint:row=>store().graphAppend('checkpoints',inward(row)), readCheckpoints:()=>read('checkpoints'),
    rewriteLedgers:next=>store().transaction(()=>{
      const expected=revision;
      const converted=Object.fromEntries(Object.entries(next).map(([kind,rows])=>[kind,rows!.map(inward)]));
      store().graphReplace(converted,expected);revision=store().revision(true);
    }),
    readSources:()=>{
      const originals=new Map(local.readSources().map(s=>[s.id,s]));
      return store().list('source').filter(s=>s.kind==='notes'||s.origin!==origin()).map(s=>originals.get(outward(s.id))??{id:outward(s.id),filePath:s.label,importedAt:s.createdAt});
    },
    upsertSource:(s:NotesSource)=>{store().registerSource({app:'learnharness',origin:origin(),externalId:s.id,label:s.filePath,kind:'notes'});local.upsertSource(s);},
    // Source provenance is retained as an identity record; core deletion removes only selected contributions.
    deleteSources:ids=>local.deleteSources(ids),
    appendSourceUsage:(id,usage)=>local.appendSourceUsage(id,usage),
    readPositions:()=>local.readPositions(), writePositions:positions=>local.writePositions(positions),
  };
}
export function noteKnowledgeCapture(record: ChatRecord): void {
  if(!sharedKnowledgeEnabled())return;
  try {captureSessionKnowledge(record);}
  catch(error) {
    // Canonical transcript persistence succeeds independently. The next turn/tool retries from it.
    console.error(`[knowledge ${record.id}] capture failed:`,error instanceof Error?error.message:String(error));
    try {
      fs.mkdirSync(PATHS.data,{recursive:true});
      writeFileAtomicSync(path.join(PATHS.data,'knowledge-capture-error.json'),JSON.stringify({chatId:record.id,message:error instanceof Error?error.message:String(error),at:new Date().toISOString()}));
    } catch { /* The transcript is durable; a later read retries capture. */ }
  }
}
