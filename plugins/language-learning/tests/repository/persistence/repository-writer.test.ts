import assert from "node:assert/strict";
import { it } from "node:test";
import { createRepositoryWriter, type RepositoryStorage, type WriteScope } from "../../../src/repository/persistence/repository-writer.ts";

const FORMAT = "repository/format.json", WORDS = "repository/words.jsonl", OBS = "repository/observations.jsonl";
const FINAL = "repository/finalized.jsonl", PENDING = "repository/pending.json";
const intro = { language: "es", kind: "word", form: "banco", formKey: "banco", meaning: "bench" };
const pose = { key: "pose-7", kind: "pose", source: { chatId: "chat-1", occurrenceId: "pose-7", revision: "p3" },
  binding: { occurrenceId: "pose-7", slot: "target/0", itemId: "w1", introduction: intro } };
const source = { chatId: "chat-1", occurrenceId: "batch-8", revision: "b3" };
const observation = (n: number) => ({ occurrenceId: `attempt-${n}`, revision: `m${n}`, observationId: `o${n}`, itemId: "w2",
  evidence: { quote: "Fui al banco: café, cafe\u0301, 銀行.", values: [0, Number.MIN_VALUE, Number.MAX_VALUE, [], [null, true, "\ud800"]] },
  interpretation: { modality: "wrote", outcome: "right", spelling: false }, provenance: { taskIds: ["task-extract", "task-resolve"] } });
const extraction = { key: "extract-8", kind: "extraction", source,
  introductions: [{ itemId: "w2", word: { ...intro, meaning: "bank" } }], observations: [observation(1), observation(2)] };

const MIB = 1024 * 1024;
const lineBytes = (line: string) => Buffer.byteLength(line, "utf8") + 1;

/** In-memory Q248 fixture: visible complete lines, flushed prefixes and uncommitted tails are distinct.
 * This checks the consumer protocol, not actual file I/O, fsync, host authority or process death. */
function memory(checkPhysicalBytes = false) {
  const text = new Map<string, string>();
  const rows = new Map<string, string[]>(), tails = new Map<string, string>(), flushed = new Map<string, number>();
  const writes: string[] = [], confirmed: string[] = [];
  type Fault = "before" | "complete" | "torn";
  let interrupt: { test: (path: string) => boolean; fault: Fault } | undefined;
  const faultAt = (path: string) => {
    if (!interrupt?.test(path)) return undefined;
    const { fault } = interrupt;
    interrupt = undefined;
    return fault;
  };
  const fail = (): never => { throw new Error("interrupted fixture write"); };
  let queue = Promise.resolve();
  let inScope = false;
  const scope: WriteScope = {
    readText: path => text.get(path),
    replaceText(path, value) {
      const fault = faultAt(path);
      if (fault === "before") fail();
      text.set(path, value);
      writes.push(path);
      if (fault) fail();
    },
    readJsonl(path, options) {
      const complete = rows.get(path) ?? [];
      if (options?.confirmDurable) { confirmed.push(path); flushed.set(path, complete.length); }
      return complete.map(line => JSON.parse(line));
    },
    appendJsonl(path, value) {
      const before = rows.get(path) ?? [], lines = value.map(row => JSON.stringify(row));
      if (checkPhysicalBytes && [...before, ...lines].reduce((sum, line) => sum + lineBytes(line), 0) > 64 * MIB)
        throw new Error("Host JSONL physical byte cap exceeded.");
      const fault = faultAt(path);
      if (fault === "before") fail();
      tails.delete(path);
      const appended = fault === "torn" ? lines.slice(0, -1) : fault === "complete" ? lines.slice(0, 1) : lines;
      if (fault === "torn") tails.set(path, lines.at(-1)!.slice(0, -1));
      rows.set(path, [...before, ...appended]);
      writes.push(path);
      if (fault) fail();
      flushed.set(path, before.length + appended.length);
    },
  };
  const storage: RepositoryStorage = {
    withWriteScope(write, options) {
      const next = queue.then(() => {
        options?.signal?.throwIfAborted();
        inScope = true;
        try { return write(scope); } finally { inScope = false; }
      });
      queue = next.then(() => {}, () => {});
      return next;
    },
  };
  return { storage, text, rows, tails, flushed, writes, confirmed, get inScope() { return inScope; },
    interrupt: (test: (path: string) => boolean, fault: Fault = "complete") => { interrupt = { test, fault }; } };
}

it("writes and reopens finalized pose introductions, bindings and accepted extraction facts", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  assert.deepEqual(await writer.write(pose), { outcome: "saved" });
  assert.deepEqual(await writer.write(extraction), { outcome: "saved" });
  const reopened = createRepositoryWriter(disk.storage, () => true);
  assert.deepEqual(await reopened.read(), {
    words: [{ itemId: "w1", word: intro }, ...extraction.introductions], bindings: [pose.binding], observations: extraction.observations,
  });
  assert.deepEqual([...disk.text.keys()].sort(), [FORMAT, PENDING].sort());
  assert.deepEqual([...disk.rows.keys()].sort(), [WORDS, OBS, FINAL].sort());
  assert.equal(disk.text.get(PENDING), "null\n");
  assert.deepEqual(JSON.parse(disk.rows.get(FINAL)![0]!), { key: pose.key, kind: pose.kind, source: pose.source,
    rows: [["word", "w1"], ["binding", "pose-7", "target/0"]], outcome: "saved" });
  assert.deepEqual(JSON.parse(disk.rows.get(FINAL)![1]!), { key: extraction.key, kind: extraction.kind, source,
    rows: [["word", "w2"], ["observation", "o1"], ["observation", "o2"]], outcome: "saved" });
  const before = disk.writes.length;
  assert.deepEqual(await reopened.write(extraction), { outcome: "duplicate" });
  assert.equal(disk.writes.length, before);
  await assert.rejects(reopened.write({ ...extraction, observations: [observation(1)] }), /conflict/i);
});

it("checks authorization before writes and slot uniqueness inside the serialized scope", async () => {
  const disk = memory();
  await assert.rejects(createRepositoryWriter(disk.storage, () => { assert.equal(disk.inScope, true); return false; }).write(pose), /authoriz/i);
  assert.deepEqual(disk.writes, []);
  const writer = createRepositoryWriter(disk.storage, () => { assert.equal(disk.inScope, true); return true; });
  const competing = { ...pose, key: "different-operation", binding: { ...pose.binding, itemId: "w3" } };
  const results = await Promise.allSettled([writer.write(pose), writer.write(competing)]);
  assert.deepEqual(results[0], { status: "fulfilled", value: { outcome: "saved" } });
  assert.equal(results[1]?.status, "rejected");
  if (results[1]?.status === "rejected") assert.match(String(results[1].reason), /conflict/i);
  assert.deepEqual((await writer.read()).bindings, [pose.binding]);
  assert.equal(disk.rows.get(WORDS)?.length, 2);
});

it("rejects an independently authorized write competing for the same observation occurrence", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  await writer.write(pose);
  const competing = { ...extraction, key: "other-extraction", introductions: [],
    observations: [{ ...observation(1), observationId: "o3", itemId: "w1" }] };
  const accepted = writer.write(extraction);
  const conflicting = writer.write(competing);
  const checked = assert.rejects(conflicting, /occurrence/i);
  assert.deepEqual(await accepted, { outcome: "saved" });
  await checked;
  assert.deepEqual((await writer.read()).observations, extraction.observations);
  assert.equal(disk.rows.get(FINAL)?.length, 2);
});

it("recovers an exact prefix without displaying it or accepting an unrelated write", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  disk.interrupt(path => path === OBS);
  await assert.rejects(writer.write(extraction), /interrupted/);
  assert.equal(disk.rows.get(WORDS)?.length, 1);
  assert.equal(disk.rows.get(OBS)?.length, 1);
  assert.equal(disk.rows.get(FINAL), undefined);
  const reopened = createRepositoryWriter(disk.storage, () => true);
  assert.deepEqual(await reopened.read(), { words: [], bindings: [], observations: [] });
  const before = disk.writes.length;
  await assert.rejects(reopened.write(pose), /recovery/i);
  await assert.rejects(reopened.write({ ...extraction, source: { ...source, revision: "changed" } }), /conflict/i);
  await assert.rejects(reopened.write({ ...extraction, observations: [observation(1), {
    ...observation(2), interpretation: { ...observation(2).interpretation, outcome: "wrong" },
  }] }), /conflict/i);
  await assert.rejects(createRepositoryWriter(disk.storage, () => false).write(extraction), /authoriz/i);
  assert.equal(disk.writes.length, before);
  assert.deepEqual(await reopened.write(extraction), { outcome: "saved" });
  assert.deepEqual((await reopened.read()).observations, extraction.observations);
  assert.equal(disk.rows.get(WORDS)?.length, 1);
  assert.equal(disk.rows.get(OBS)?.length, 2);
  assert.ok(disk.confirmed.includes(WORDS) && disk.confirmed.includes(OBS));
});

it("keeps complete receipts unpublished while pending, whether or not the receipt flushed", async t => {
  for (const flushed of [false, true]) await t.test(flushed ? "flushed receipt, interrupted pending clear" : "complete unflushed receipt", async () => {
    const disk = memory();
    const writer = createRepositoryWriter(disk.storage, () => true);
    await writer.write(pose);
    const published = await writer.read();
    let pendingWrites = 0;
    if (flushed) disk.interrupt(path => path === PENDING && ++pendingWrites === 2, "before");
    else disk.interrupt(path => path === FINAL);
    await assert.rejects(writer.write(extraction), /interrupted/);
    assert.equal(disk.rows.get(FINAL)?.length, 2);
    assert.equal(disk.flushed.get(FINAL), flushed ? 2 : 1);
    assert.notEqual(disk.text.get(PENDING), "null\n");
    const reopened = createRepositoryWriter(disk.storage, () => true);
    const before = disk.writes.length;
    assert.deepEqual(await reopened.read(), published);
    await assert.rejects(createRepositoryWriter(disk.storage, () => false).write(extraction), /authoriz/i);
    assert.deepEqual(disk.confirmed, []);
    assert.equal(disk.writes.length, before);
    assert.deepEqual(await reopened.write(extraction), { outcome: "duplicate" });
    assert.deepEqual(disk.confirmed, [WORDS, OBS, FINAL]);
    assert.equal(disk.flushed.get(FINAL), 2);
    assert.deepEqual(disk.writes.slice(before), [PENDING]);
    assert.deepEqual((await reopened.read()).observations, extraction.observations);
  });
});

it("recovers from a durable pending plan before the first row", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  disk.interrupt(path => path === PENDING);
  await assert.rejects(writer.write(pose), /interrupted/);
  assert.deepEqual(disk.writes, [FORMAT, PENDING]);
  assert.equal(disk.rows.size, 0);
  const reopened = createRepositoryWriter(disk.storage, () => true);
  assert.deepEqual(await reopened.read(), { words: [], bindings: [], observations: [] });
  assert.deepEqual(await reopened.write(pose), { outcome: "saved" });
  assert.deepEqual((await reopened.read()).bindings, [pose.binding]);
});

it("retries torn word, observation and receipt tails without read-side repair", async t => {
  for (const [path, intent] of [[WORDS, pose], [OBS, extraction], [FINAL, extraction]] as const) await t.test(path, async () => {
    const disk = memory();
    const writer = createRepositoryWriter(disk.storage, () => true);
    disk.interrupt(file => file === path, "torn");
    await assert.rejects(writer.write(intent), /interrupted/);
    assert.ok(disk.tails.has(path));
    const reopened = createRepositoryWriter(disk.storage, () => true);
    assert.deepEqual(await reopened.read(), { words: [], bindings: [], observations: [] });
    assert.ok(disk.tails.has(path));
    assert.deepEqual(disk.confirmed, []);
    assert.deepEqual(await reopened.write(intent), { outcome: "saved" });
    assert.equal(disk.tails.size, 0);
    assert.equal(disk.rows.get(FINAL)?.length, 1);
    const view = await reopened.read();
    if (intent === pose) assert.deepEqual(view.bindings, [pose.binding]);
    else assert.deepEqual(view.observations, extraction.observations);
  });
});

it("refuses noncanonical inputs before writing any file", async t => {
  const sparse = [, 1], decorated = Object.assign([1], { extra: true });
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  const values = [
    ["negative zero", -0], ["NaN", NaN], ["positive infinity", Infinity], ["negative infinity", -Infinity],
    ["sparse array", sparse], ["decorated array", decorated], ["undefined", undefined], ["date", new Date(0)],
    ["function", () => 1], ["symbol", Symbol("unexpected")], ["null prototype", Object.create(null)], ["cycle", cycle],
  ] as const;
  for (const [label, value] of values) await t.test(label, async () => {
    const disk = memory();
    const writer = createRepositoryWriter(disk.storage, () => true);
    await assert.rejects(writer.write({ ...extraction, observations: [{ ...observation(1), evidence: { value } }] }), /canonical/i);
    assert.deepEqual(disk.writes, []);
  });
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  let getterCalled = false;
  const evidence = { get value() { getterCalled = true; return 1; } };
  await assert.rejects(writer.write({ ...extraction, observations: [{ ...observation(1), evidence }] }), /canonical/i);
  assert.equal(getterCalled, false);
  let proxyCalled = false;
  const proxy = new Proxy({}, { ownKeys() { proxyCalled = true; return []; } });
  await assert.rejects(writer.write({ ...extraction, observations: [{ ...observation(1), evidence: proxy }] }), /canonical/i);
  assert.equal(proxyCalled, false);
  await assert.rejects(writer.write({ ...pose, extra: true }), /shape/i);
  assert.deepEqual(disk.writes, []);
});

it("bounds prepared JSONL row depth before staging without flattening admitted facts", async () => {
  const withEvidenceDepth = (levels: number) => {
    let value: unknown = "kept";
    for (let i = 0; i < levels; i++) value = [value];
    return { ...extraction, observations: [{ ...observation(1), evidence: { value } }] };
  };
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  // The evidence value starts at depth 3: ledger row → observation → evidence → value.
  await assert.rejects(writer.write(withEvidenceDepth(62)), /JSONL row nesting depth cap/);
  await assert.rejects(writer.write(withEvidenceDepth(10_000)), /input nesting depth cap/);
  assert.deepEqual(disk.writes, []);
  assert.deepEqual(await writer.write(pose), { outcome: "saved" });
  const boundary = withEvidenceDepth(61);
  assert.deepEqual(await writer.write(boundary), { outcome: "saved" });
  assert.deepEqual((await writer.read()).observations, boundary.observations);
});

it("refuses capacity overflow before staging or creating a format file", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  const evidence = { quote: "é".repeat(512 * 1024) }; // One MiB before the rest of the encoded row.
  await assert.rejects(writer.write({ ...extraction, observations: [{ ...observation(1), evidence }] }), /cap/i);
  const observations = Array.from({ length: 18 }, (_, i) => ({ ...observation(i), evidence: { quote: "a".repeat(960 * 1024) } }));
  await assert.rejects(writer.write({ ...extraction, observations }), /cap/i);
  assert.deepEqual(disk.writes, []);
});

/** Seed published, individually fitting batches without repeatedly replaying the full history to fill a ledger. */
function seedObservations(disk: ReturnType<typeof memory>, count: number, quote = "", padded = false) {
  const observations: string[] = [], receipts = [...(disk.rows.get(FINAL) ?? [])];
  const batchSize = quote ? 8 : 1000;
  for (let start = 0; start < count; start += batchSize) {
    const key = `history-${start}`, refs: string[][] = [];
    for (let i = start; i < Math.min(start + batchSize, count); i++) {
      const id = `old-${i}`;
      const line = JSON.stringify({ operationKey: key, observation: { occurrenceId: id, revision: "1", observationId: id,
        itemId: "w1", evidence: { quote }, interpretation: {}, provenance: {} } });
      observations.push(padded ? " ".repeat(MIB - 1 - lineBytes(line)) + line : line);
      refs.push(["observation", id]);
    }
    receipts.push(JSON.stringify({ key, kind: "extraction", source: { ...source, occurrenceId: key }, rows: refs, outcome: "saved" }));
  }
  disk.rows.set(OBS, observations);
  disk.rows.set(FINAL, receipts);
  disk.flushed.set(OBS, observations.length);
  disk.flushed.set(FINAL, receipts.length);
}

it("refuses the cumulative JSONL row cap before staging independently of byte caps", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  await writer.write(pose);
  seedObservations(disk, 100_000);
  const before = disk.writes.length;
  await assert.rejects(writer.write(extraction), /row count cap/i);
  assert.equal(disk.writes.length, before);
  assert.equal(disk.text.get(PENDING), "null\n");
});

it("refuses the cumulative compact byte cap before staging independently of row and pending caps", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  await writer.write(pose);
  seedObservations(disk, 64, "a".repeat(MIB - 2048));
  const before = disk.writes.length;
  const evidence = { quote: "a".repeat(256 * 1024) };
  await assert.rejects(writer.write({ ...extraction, observations: [{ ...observation(1), evidence }] }), /compact JSONL byte cap/i);
  assert.equal(disk.writes.length, before);
  assert.equal(disk.text.get(PENDING), "null\n");
});

it("leaves a safe blocked pending write when the host refuses the physical byte cap", async () => {
  const disk = memory(true);
  const writer = createRepositoryWriter(disk.storage, () => true);
  await writer.write(pose);
  seedObservations(disk, 64, "", true); // Same parsed rows as compact encoding, but almost 64 MiB on the host.
  const published = await writer.read(), before = disk.writes.length;
  await assert.rejects(writer.write(extraction), /Host JSONL physical byte cap/i);
  assert.deepEqual(disk.writes.slice(before), [PENDING, WORDS]);
  assert.notEqual(disk.text.get(PENDING), "null\n");
  assert.deepEqual(await writer.read(), published);
  await assert.rejects(writer.write(pose), /recovery/i);
  await assert.rejects(writer.write(extraction), /Host JSONL physical byte cap/i);
  assert.deepEqual(disk.writes.slice(before), [PENDING, WORDS]);
  assert.deepEqual(await writer.read(), published);
});

it("fails closed on unknown format, unexplained rows, missing finalized facts and conflicting prefixes", async () => {
  const disk = memory();
  const writer = createRepositoryWriter(disk.storage, () => true);
  disk.text.set(FORMAT, '{"version":2}\n');
  await assert.rejects(writer.read(), /format/i);
  disk.text.delete(FORMAT);
  disk.rows.set(WORDS, ['{}']);
  await assert.rejects(writer.read(), /format/i);
  disk.rows.clear();
  await writer.write(extraction);
  const facts = disk.rows.get(OBS)!;
  disk.rows.set(OBS, facts.slice(0, 1));
  await assert.rejects(writer.read(), /finalized/i);

  const partial = memory();
  const interrupted = createRepositoryWriter(partial.storage, () => true);
  partial.interrupt(path => path === OBS);
  await assert.rejects(interrupted.write(extraction), /interrupted/);
  const row = JSON.parse(partial.rows.get(OBS)![0]!);
  row.observation.interpretation.outcome = "wrong";
  partial.rows.set(OBS, [JSON.stringify(row)]);
  await assert.rejects(interrupted.write(extraction), /prefix/i);
  assert.equal(partial.rows.get(FINAL), undefined);
});
