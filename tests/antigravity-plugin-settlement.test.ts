import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Type } from "typebox";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import type { PluginAgentSnapshot } from "../src/core/plugin-agents.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-plugin-settlement-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
after(() => rmSync(scratch, { recursive: true, force: true }));
const { createPluginAgentService } = await import("../src/agent/plugin-agents.ts");
const { createPluginAgentRecordStore } = await import("../src/store/plugin-agent-records.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const model = modelFromAntigravityOffer({ id: "fixture-managed", name: "Fixture managed" });
const engine = { model, level: "off" as const, streamFn: () => { throw new Error("No Pi inference for AGY fixture"); } };
const definition = { id: "native", instructions: "Fixture", model: { provider: model.provider, id: model.id, thinkingLevel: "high" as const }, tools: [
	{ name: "ask", kind: "input" as const, description: "Ask", parameters: Type.Object({}), resultSchema: Type.String() },
] };
const fixture = (hangAfterPose = false): RunAcpBinary => (_args, options) => spawn(process.execPath, ["-e", `
const rl=require('node:readline').createInterface({input:process.stdin});
let server,resumed; const sessionId='fixture-private-session';
const send=obj=>process.stdout.write(JSON.stringify(obj)+'\\n');
const reply=(id,result)=>send({jsonrpc:'2.0',id,result});
const mcp=async (method,params)=>fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
rl.on('line',async line=>{
 const r=JSON.parse(line);
 if(r.method==='initialize') reply(r.id,{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.25'},agentCapabilities:{mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
 else if(r.method==='session/new'||r.method==='session/resume'){
  resumed=r.method==='session/resume'; server=r.params.mcpServers[0]; await mcp('tools/list',{});
  reply(r.id,{sessionId,configOptions:[{id:'model',type:'select',currentValue:'fixture-managed',options:[{value:'fixture-managed',name:'Fixture managed'}]}]});
 } else if(r.method==='session/close') reply(r.id,{});
 else if(r.method==='session/prompt'){
  if(!resumed && JSON.stringify(r.params.prompt).includes('Pose')){
   await mcp('tools/call',{name:'ask',arguments:{}});
   if(!${hangAfterPose}) reply(r.id,{stopReason:'cancelled'});
  }else{
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Done'}}}});
   reply(r.id,{stopReason:'end_turn'});
  }
 }
});`], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });

type Service = ReturnType<typeof createPluginAgentService>;
function until(service: Service, id: string, condition: (snapshot: PluginAgentSnapshot) => boolean): Promise<PluginAgentSnapshot> {
	return new Promise(resolve => {
		const unsubscribe = service.subscribe(id, snapshot => {
			if (condition(snapshot)) queueMicrotask(() => { unsubscribe(); resolve(snapshot); });
		});
	});
}

test("managed native snapshots prove current stored owner, exact prefix, pending occurrence and cached effective model/effort without writes or probes", { timeout: 15_000 }, async () => {
	setAntigravityModels([model]);
	const directory = join(scratch, "original");
	const store = createPluginAgentRecordStore(directory);
	let spawns = 0, engines = 0, writes = 0;
	let refuseEngine = false;
	const make = (records = store) => createPluginAgentService({ store: { ...records, save: record => { writes++; records.save(record); } }, engineFor: () => { engines++; if (refuseEngine) throw new Error("Fixture local admission refusal"); return engine; }, runAcp: (...args) => { spawns++; return fixture()(...args); } });
	let service = make();
	service.register(definition);
	const id = service.create(definition.id).id;
	try {
		assert.equal(service.get(id).status, "idle", "empty native agent may start a fresh task");
		await service.send(id, "Pose a question", { requestId: "pose" });
		const waiting = JSON.parse(JSON.stringify(await until(service, id, snapshot => snapshot.status !== "running"))) as PluginAgentSnapshot;
		assert.equal(waiting.status, "waiting", waiting.error);
		const pending = waiting.pending[0]!;
		const durable = store.get(id)!;
		assert.ok(durable.antigravityResume);
		await service.dispose();
		service = make();
		assert.match(service.get(id).error ?? "", /definition unavailable/);
		service.register(definition);
		assert.deepEqual(service.get(id), waiting);
		const readsBaseline = { writes, engines, spawns };
		setAntigravityModels([]);
		assert.match(service.get(id).error ?? "", /metadata is not available yet/);
		assert.equal(service.list()[0]?.status, "error");
		const cold = await until(service, id, () => true);
		assert.deepEqual(cold.pending, waiting.pending);
		assert.deepEqual(cold.messages, waiting.messages);
		setAntigravityModels([{ ...model, reasoning: true, thinkingLevelMap: { high: "high" } }]);
		assert.match(service.get(id).error ?? "", /no synchronized reference/, "requested high now actually resolves to high rather than the original clamped off");
		await assert.rejects(service.answer(id, pending.toolCallId, "Answer", { requestId: "wrong-effort" }), /no synchronized reference/);
		setAntigravityModels([model]);
		assert.deepEqual(service.get(id), waiting);
		assert.deepEqual({ writes, engines, spawns }, readsBaseline, "snapshots and known refusal do not mutate or probe");
		assert.deepEqual(store.get(id), durable);

		const copiedStore = createPluginAgentRecordStore(join(scratch, "copy"));
		copiedStore.save(durable);
		const copied = make(copiedStore);
		copied.register(definition);
		try {
			assert.equal(copied.get(id).status, "error");
			assert.deepEqual(copied.get(id).pending, waiting.pending);
			await assert.rejects(copied.answer(id, pending.toolCallId, "Wrong owner", { requestId: "copy" }), /no synchronized reference/);
			assert.deepEqual(copiedStore.get(id), durable);
		} finally { await copied.dispose(); }

		// Same owner, rewritten occurrence/record: a stale loaded object must
		// never authorize an answer, even when its own digest is still valid.
		store.save({ ...durable, pending: [{ ...pending, toolCallId: "rewritten" }] });
		assert.match(service.get(id).error ?? "", /record changed or was removed/);
		await assert.rejects(service.answer(id, pending.toolCallId, "Stale", { requestId: "stale" }), /record changed or was removed/);
		await service.dispose();
		service = make();
		service.register(definition);
		assert.match(service.get(id).error ?? "", /no synchronized reference/);
		await service.dispose();
		store.save(durable);
		service = make();
		const removeDefinition = service.register(definition);
		assert.equal(service.get(id).status, "waiting");
		// Cold admission may use the established async engine path. A valid
		// current restored reference still accepts exactly once.
		setAntigravityModels([]);
		await service.answer(id, pending.toolCallId, "Actual answer", { requestId: "answer" });
		setAntigravityModels([model]);
		const idle = await until(service, id, snapshot => snapshot.status !== "running");
		assert.equal(idle.status, "idle", idle.error);
		const settled = store.get(id)!;
		assert.ok(settled.antigravityResume);
		// A refused local dispatch leaves the valid synchronized prefix and
		// unsent user input, not a new native turn. Retry must prove it again.
		refuseEngine = true;
		await service.send(id, "Follow-up", { requestId: "refused" });
		const refused = await until(service, id, snapshot => snapshot.status !== "running");
		assert.match(refused.error ?? "", /local admission refusal/);
		const runnable = store.get(id)!;
		assert.deepEqual(runnable.antigravityResume, settled.antigravityResume);
		refuseEngine = false;
		const badRunStore = createPluginAgentRecordStore(join(scratch, "copy-run"));
		badRunStore.save(runnable);
		const badRun = make(badRunStore);
		badRun.register(definition);
		try {
			const beforeRun = { writes, engines, spawns };
			await assert.rejects(badRun.run(id, { requestId: "wrong-run" }), /no synchronized reference/);
			assert.deepEqual({ writes, engines, spawns }, beforeRun);
			assert.deepEqual(badRunStore.get(id), runnable);
		} finally { await badRun.dispose(); }
		await service.run(id, { requestId: "retry" });
		assert.equal((await until(service, id, snapshot => snapshot.status !== "running")).status, "idle");
		const beforeDelete = { writes, engines, spawns };
		rmSync(join(directory, `${id}.json`));
		assert.match(service.get(id).error ?? "", /record changed or was removed/);
		await assert.rejects(service.send(id, "Stale send", { requestId: "deleted" }), /record changed or was removed/);
		assert.deepEqual({ writes, engines, spawns }, beforeDelete);
		removeDefinition();
		// unregistering a stale service must not recreate deleted records.
		assert.equal(store.get(id), null);
	} finally { await service.dispose(); setAntigravityModels([model]); }
});

test("cancel after native admission preserves historical pending pose, but cannot project waiting authority", { timeout: 15_000 }, async () => {
	setAntigravityModels([model]);
	const store = createPluginAgentRecordStore(join(scratch, "cancel"));
	const service = createPluginAgentService({ store, engineFor: () => engine, runAcp: fixture(true) });
	const unregister = service.register(definition);
	const id = service.create(definition.id).id;
	try {
		await service.send(id, "Pose a question", { requestId: "pose" });
		const running = await until(service, id, snapshot => snapshot.status === "running" && snapshot.pending.length === 1);
		assert.equal(running.status, "running", "actual writer is not projected as an error before settlement");
		service.abort(id);
		const cancelled = service.get(id);
		assert.equal(cancelled.status, "error");
		assert.deepEqual(cancelled.pending, running.pending);
		assert.deepEqual(cancelled.messages, running.messages);
		assert.equal(store.get(id)?.antigravityResume, undefined);
		assert.match(cancelled.error ?? "", /no synchronized reference/);
		unregister();
		assert.match(service.get(id).error ?? "", /definition unavailable/);
		service.register(definition);
		assert.equal(service.get(id).status, "error");
		assert.deepEqual(service.get(id).pending, running.pending);
	} finally { await service.dispose(); }
});
