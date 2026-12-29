// Dictogloss rebuilds.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { formKey } from "../../../src/repository/words/normalize.ts";
import { PASSAGE, dictoglossConclude, dictoglossPayload, dictoglossPose, dictoglossSubmit } from "../questions/dictogloss-fixtures.ts";
import { harness, resolveSame, freeRecall } from "./pipeline-harness.ts";

it("saves a dictogloss rebuild word by word at hear_type with the type dictogloss: a judged word the extractor gives nothing for is a miss the code saves, one said another way saves nothing, a right on a word that is not in the rebuild is saved wrong unless it was typed in pinyin, and a word declared by a known spelling and written by its saved form stays right", async t => {
  const right = (message_id: string, used_form: string, quote = used_form, modality = "wrote") => ({ message_id, modality, task: "cued_recall", help: "none", outcome: "right", used_form, quote });
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return {
      items: [
        { kind: "word", form: "博物馆", meaning: "museum", basis: "tested", observations: [right("g1", "博物馆"), right("g2", "博物馆"), right("g3", "bówùguǎn", "bówùguǎn", "heard"), right("g4", "博物馆")] },
        { kind: "word", form: "参观", meaning: "to visit", basis: "tested", observations: [right("g1", "参观"), right("g3", "参观")] },
        // The extractor says 香菜 is right in g3, but the rebuild has no 香菜.
        { kind: "word", form: "香菜", meaning: "cilantro", basis: "tested", observations: [right("g1", "香菜"), right("g3", "不要")] },
      ],
      // 我们去了博物馆 for 我们参观了博物馆.
      said_another_way: [{ message_id: "g2", form: "参观", quote: "我们去了博物馆。" }],
    };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["zh"] });
  t.after(h.dispose);
  const forms = ["博物馆", "参观", "香菜"];
  const saved = (form: string) => ({ ref: form, language: "zh", kind: "word" as const, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x1", forms.map(saved), [
    ...forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form })),
    { ...freeRecall("x9", "博物館"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "博物馆" },
  ] as never);
  const [museum, visit, cilantro] = forms.map(form => h.store.itemByKey("zh", form)!.id);
  const target = [museum!, visit!, cilantro!].map(id => ({ id }));
  h.record.kind = "language-learning:zh-practice" as never;
  h.record.messages = [
    ...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, { status: "answered", rebuild: PASSAGE, listens: 2 }), ...dictoglossConclude(1),
    ...dictoglossPose(2, dictoglossPayload(target)),
    dictoglossSubmit("g2", 2, { status: "answered", rebuild: "上周我和朋友去了上海。我们去了博物馆。", listens: 2 }, "上海 参观 博物馆 羊肉面 香菜"), ...dictoglossConclude(2, "movedOn"),
    ...dictoglossPose(3, dictoglossPayload(target)),
    dictoglossSubmit("g3", 3, { status: "answered", rebuild: "上周我和朋友去了上海。我们参观了 bówùguǎn。我要了一碗羊肉面，不要。", listens: 2 }), ...dictoglossConclude(3, "movedOn"),
    ...dictoglossPose(4, dictoglossPayload([{ form: "博物館" }], "我们参观了博物館。")), dictoglossSubmit("g4", 4, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), ...dictoglossConclude(4),
    ...dictoglossPose(5, dictoglossPayload([{ id: cilantro! }])), dictoglossSubmit("g5", 5, { status: "answered", dontKnow: true, listens: 2 }), ...dictoglossConclude(5, "movedOn"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.calls[0]!.input.rebuilds.g2, { ids: target.map(entry => entry.id), keys: ["博物馆", "参观", "香菜", "博物館"] }, "the extractor's check knows the rebuilds and their judged words");
  assert.equal(h.calls[0]!.input.evidence.g2, "上周我和朋友去了上海。我们去了博物馆。", "the notes are never evidence");
  const at = (item: number, message: string) => h.store.allObservations(item).find(o => o.message_id === message);
  const row = (o: ReturnType<typeof at>) => (o ? [o.modality, o.task, o.question_form, o.question_type, o.help, o.outcome] : null);
  for (const item of [museum!, visit!, cilantro!]) assert.deepEqual(row(at(item, "g1")), ["wrote", "cued_recall", "hear_type", "dictogloss", "none", "right"], "each judged word unaided and right");
  assert.deepEqual(row(at(museum!, "g2")), ["wrote", "cued_recall", "hear_type", "dictogloss", "none", "right"]);
  const leftOut = at(cilantro!, "g2")!;
  assert.deepEqual([...row(leftOut)!, leftOut.quote], ["heard", "cued_recall", "hear_type", "dictogloss", "none", "wrong", "(left out of the rebuild)"], "left out of the rebuild, whatever the notes hold");
  assert.equal(at(visit!, "g2"), undefined, "said another way saves nothing");
  assert.deepEqual(row(at(cilantro!, "g3")), ["wrote", "cued_recall", "hear_type", "dictogloss", "none", "wrong"], "not in the rebuild, never right");
  assert.deepEqual(row(at(museum!, "g3")), ["heard", "cued_recall", "hear_type", "dictogloss", "none", "right"], "typed in pinyin, right for hearing");
  assert.deepEqual(h.store.aliases(museum!), ["博物館"], "pinyin teaches no spelling");
  assert.deepEqual(row(at(visit!, "g3")), ["wrote", "cued_recall", "hear_type", "dictogloss", "none", "right"]);
  assert.deepEqual(row(at(museum!, "g4")), ["wrote", "cued_recall", "hear_type", "dictogloss", "none", "right"], "declared by a known spelling, written by its saved form");
  assert.equal(at(cilantro!, "g5"), undefined, "\"I don't know\" is no rebuild: no word is left out of it");
});

it("runs the dictogloss presence check whatever modality the extractor gives, and exempts only a word typed in Latin letters that the rebuild of a language not written in them holds, saved as heard; in a script written with spaces it trusts a quoted used form that stands in the rebuild as whole words, so \"Haus\" for Museum is saved right, and still catches one that is only part of a word, such as \"Hau\"", async t => {
  const right = (message_id: string, used_form: string, modality: string, quote = used_form) => ({ message_id, modality, task: "cued_recall", help: "none", outcome: "right", used_form, quote });
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return given.language === "de"
      ? { items: [{ kind: "word", form: "Museum", meaning: "museum", basis: "tested", observations: [right("d1", "Haus", "heard", "Wir besuchten das Haus."), right("d2", "Hau", "heard", "Wir besuchten das Haus.")] }] }
      : { items: [{ kind: "word", form: "香菜", meaning: "cilantro", basis: "tested",
        observations: [right("g1", "不要", "read"), right("g2", "不要", "heard"), right("g3", "xiāng cài", "wrote")] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["zh", "de"] });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [
    { ref: "c", language: "zh", kind: "word", form: "香菜", form_key: "香菜", meaning: "cilantro" },
    { ref: "m", language: "de", kind: "word", form: "Museum", form_key: "museum", meaning: "museum" },
  ], [
    { ...freeRecall("x1", "香菜"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "c" },
    { ...freeRecall("x2", "Museum"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "m" },
  ] as never);
  const cilantro = h.store.itemByKey("zh", "香菜")!.id;
  const museum = h.store.itemByKey("de", "museum")!.id;
  h.record.kind = "language-learning:zh-practice" as never;
  h.record.messages = [
    ...dictoglossPose(1, dictoglossPayload([{ id: cilantro }], "我要了一碗羊肉面，不要香菜。")),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我要了一碗羊肉面，不要。", listens: 2 }), ...dictoglossConclude(1, "movedOn"),
    ...dictoglossPose(2, dictoglossPayload([{ id: cilantro }], "我要了一碗羊肉面，不要香菜。")),
    dictoglossSubmit("g2", 2, { status: "answered", rebuild: "我要了一碗羊肉面，不要。", listens: 2 }), ...dictoglossConclude(2, "movedOn"),
    ...dictoglossPose(3, dictoglossPayload([{ id: cilantro }], "我要了一碗羊肉面，不要香菜。")),
    dictoglossSubmit("g3", 3, { status: "answered", rebuild: "我要了一碗羊肉面，不要 xiāng cài。", listens: 2 }), ...dictoglossConclude(3),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const at = (item: number, message: string) => h.store.allObservations(item).find(o => o.message_id === message);
  const row = (o: ReturnType<typeof at>) => (o ? [o.modality, o.outcome] : null);
  assert.deepEqual(row(at(cilantro, "g1")), ["heard", "wrong"], "marked read, but 香菜 is not in the rebuild");
  assert.deepEqual(row(at(cilantro, "g2")), ["heard", "wrong"], "marked heard, but nothing in the rebuild is typed in Latin letters");
  assert.deepEqual(row(at(cilantro, "g3")), ["heard", "right"], "typed in pinyin and in the rebuild: right for hearing, whatever the extractor marks");
  assert.deepEqual(h.store.aliases(cilantro), [], "pinyin teaches no spelling");
  h.record.kind = "language-learning:de-practice" as never;
  h.record.messages = [
    ...dictoglossPose(4, dictoglossPayload([{ id: museum }], "Wir besuchten das Museum.", "de")),
    dictoglossSubmit("d1", 4, { status: "answered", rebuild: "Wir besuchten das Haus.", listens: 2 }), ...dictoglossConclude(4, "movedOn"),
    ...dictoglossPose(5, dictoglossPayload([{ id: museum }], "Wir besuchten das Museum.", "de")),
    dictoglossSubmit("d2", 5, { status: "answered", rebuild: "Wir besuchten das Haus.", listens: 2 }), ...dictoglossConclude(5, "movedOn"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(row(at(museum, "d1")), ["heard", "right"], "the quoted used form stands in the rebuild as a whole word: trusted, though it is another word");
  assert.deepEqual(row(at(museum, "d2")), ["heard", "wrong"], "a used form that is only part of a word of the rebuild is still caught, and Latin letters give no exemption here");
});

it("in German a right on einkaufen whose quoted used form is split, \"kaufe … ein\" in \"Ich kaufe im Markt ein.\", is saved right, its parts checked as whole words of the rebuild, while \"kaufe … ei\" is saved wrong", async t => {
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [{ kind: "word", form: "einkaufen", meaning: "to shop", basis: "tested", observations: [
      { message_id: "d1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "kaufe … ein", quote: "Ich kaufe im Markt ein." },
      { message_id: "d2", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "kaufe … ei", quote: "Ich kaufe im Markt ein." }] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["de"] });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "e", language: "de", kind: "word", form: "einkaufen", form_key: "einkaufen", meaning: "to shop" }],
    [{ ...freeRecall("x1", "einkaufen"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "e" }] as never);
  const shop = h.store.itemByKey("de", "einkaufen")!.id;
  h.record.kind = "language-learning:de-practice" as never;
  h.record.messages = [
    ...dictoglossPose(1, dictoglossPayload([{ id: shop }], "Ich kaufe im Markt ein.", "de")), dictoglossSubmit("d1", 1, { status: "answered", rebuild: "Ich kaufe im Markt ein.", listens: 2 }), ...dictoglossConclude(1, "movedOn"),
    ...dictoglossPose(2, dictoglossPayload([{ id: shop }], "Ich kaufe im Markt ein.", "de")), dictoglossSubmit("d2", 2, { status: "answered", rebuild: "Ich kaufe im Markt ein.", listens: 2 }), ...dictoglossConclude(2, "movedOn"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const at = (message: string) => h.store.allObservations(shop).find(o => o.message_id === message);
  assert.deepEqual([at("d1")?.outcome, at("d1")?.used_form], ["right", "kaufe … ein"], "kaufe … ein: both parts stand in the rebuild");
  assert.equal(at("d2")?.outcome, "wrong", "kaufe … ei: \"ei\" is only part of a word of the rebuild");
});

it("in a script written without spaces, another judged word's named form does not make a row right: the rebuild check reads only the row's own named form (猫 as ねこ, a right on 犬 from ねこ is saved wrong)", async t => {
  let dog = 0;
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds.find((id: number) => id === dog), basis: "tested",
      observations: [{ message_id: "j1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "ねこ", quote: "ねこがいます。" }] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["ja"] });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", ["猫", "犬"].map(form => ({ ref: form, language: "ja", kind: "word" as const, form, form_key: form, meaning: form })),
    ["猫", "犬"].map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  const cat = h.store.itemByKey("ja", "猫")!.id;
  dog = h.store.itemByKey("ja", "犬")!.id;
  h.record.kind = "language-learning:ja-practice" as never;
  h.record.messages = [...dictoglossPose(1, dictoglossPayload([{ id: cat, appears_as: "ねこ" }, { id: dog }], "ねこと犬がいます。", "ja")),
    dictoglossSubmit("j1", 1, { status: "answered", rebuild: "ねこがいます。", listens: 2 }), ...dictoglossConclude(1)] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.store.allObservations(dog).find(o => o.message_id === "j1")?.outcome, "wrong");
});

it("keeps a right dictogloss answer whose judged word the rebuild holds with a space typed inside it, in a language written without spaces", async t => {
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [{ kind: "word", form: "羊肉面", meaning: "lamb noodles", basis: "tested",
      observations: [{ message_id: "g1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "羊肉 面", quote: "羊肉 面" }] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["zh"] });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "y", language: "zh", kind: "word", form: "羊肉面", form_key: "羊肉面", meaning: "lamb noodles" }],
    [{ ...freeRecall("x1", "羊肉面"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "y" }] as never);
  const lamb = h.store.itemByKey("zh", "羊肉面")!.id;
  h.record.kind = "language-learning:zh-practice" as never;
  h.record.messages = [...dictoglossPose(1, dictoglossPayload([{ id: lamb }], "我要了一碗羊肉面。")),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我要了一碗 羊肉 面。", listens: 2 }), ...dictoglossConclude(1)] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.store.allObservations(lamb).find(o => o.message_id === "g1")?.outcome, "right");
});

it("keeps a right dictogloss answer when the rebuild holds the word, a spelling the extractor marks in the batch, the passage's named form, or, in a script written with spaces, the form the extractor quoted, and saves it wrong otherwise", async t => {
  const right = (message_id: string, used_form: string, quote: string, extra: object = {}) => ({ message_id, modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form, quote, ...extra });
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") {
      const items: Record<string, object[]> = {
        de: [{ kind: "word", form: "essen", meaning: "to eat", basis: "tested", observations: [right("d1", "esse", "Ich esse ihn jetzt.")] }],
        it: [{ kind: "word", form: "l'amico", meaning: "the friend", basis: "tested", observations: [right("i1", "amico", "Il mio amico è qui.")] }],
        ko: [{ kind: "word", form: "물", meaning: "water", basis: "tested", observations: [right("k1", "물을", "물을 주세요.")] }],
        ja: [{ kind: "word", form: "猫", meaning: "cat", basis: "tested", observations: given.evidence.j2 !== undefined ? [right("j2", "ネコ", "ネコがいます。")]
          : [right("j1", "ネコ", "ネコがいます。", { spelling: true }), right("j3", "ねこ", "ねこがいます。")] }],
        pt: [{ kind: "word", form: "a mesa", meaning: "the table", basis: "tested", observations: [right("p1", "mesa", "A mesa é grande.")] }],
      };
      return { items: items[given.language] };
    }
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["de", "it", "ko", "ja", "pt"] });
  t.after(h.dispose);
  const words = [["de", "essen"], ["it", "l'amico"], ["ko", "물"], ["ja", "猫"], ["pt", "a casa"], ["pt", "a mesa"]] as const;
  await h.store.saveBatch("old", "x1", words.map(([language, form]) => ({ ref: form, language, kind: "word" as const, form, form_key: formKey(form, language), meaning: form })),
    words.map(([, form], i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form })) as never);
  const id = (language: string, form: string) => h.store.itemByKey(language, formKey(form, language))!.id;
  const outcome = (itemId: number, message: string) => { const o = h.store.allObservations(itemId).find(x => x.message_id === message); return o ? [o.outcome, o.quote] : null; };
  const run = async (language: string, messages: unknown[]) => {
    h.record.kind = `language-learning:${language}-practice` as never;
    h.record.messages = messages as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
  };
  await run("de", [...dictoglossPose(1, dictoglossPayload([{ id: id("de", "essen") }], "Wir essen ihn jetzt.", "de")),
    dictoglossSubmit("d1", 1, { status: "answered", rebuild: "Ich esse ihn jetzt.", listens: 2 }), ...dictoglossConclude(1)]);
  assert.deepEqual(outcome(id("de", "essen"), "d1"), ["right", "Ich esse ihn jetzt."], "the quoted form stands in the rebuild, in a script written with spaces");
  await run("it", [...dictoglossPose(2, dictoglossPayload([{ id: id("it", "l'amico") }], "L'amico di Marco è qui.", "it")),
    dictoglossSubmit("i1", 2, { status: "answered", rebuild: "Il mio amico è qui.", listens: 2 }), ...dictoglossConclude(2)]);
  assert.deepEqual(outcome(id("it", "l'amico"), "i1")?.[0], "right");
  await run("ko", [...dictoglossPose(3, dictoglossPayload([{ id: id("ko", "물") }], "물을 주세요.", "ko")),
    dictoglossSubmit("k1", 3, { status: "answered", rebuild: "물을 주세요.", listens: 2 }), ...dictoglossConclude(3)]);
  assert.deepEqual(outcome(id("ko", "물"), "k1")?.[0], "right", "Korean is written with spaces");
  // First, in a batch of its own: the extractor marks no spelling there.
  await run("ja", [...dictoglossPose(5, dictoglossPayload([{ id: id("ja", "猫") }], "猫がいます。", "ja")), dictoglossSubmit("j2", 5, { status: "answered", rebuild: "ネコがいます。", listens: 2 }), ...dictoglossConclude(5)]);
  await run("ja", [
    ...dictoglossPose(4, dictoglossPayload([{ id: id("ja", "猫") }], "猫がいます。", "ja")), dictoglossSubmit("j1", 4, { status: "answered", rebuild: "ネコがいます。", listens: 2 }), ...dictoglossConclude(4),
    ...dictoglossPose(6, dictoglossPayload([{ id: id("ja", "猫"), appears_as: "ねこ" }], "ねこがいます。", "ja")), dictoglossSubmit("j3", 6, { status: "answered", rebuild: "ねこがいます。", listens: 2 }), ...dictoglossConclude(6),
  ]);
  assert.deepEqual(outcome(id("ja", "猫"), "j1")?.[0], "right", "a spelling the extractor marks in this batch");
  assert.deepEqual(outcome(id("ja", "猫"), "j2")?.[0], "wrong", "in a script written without spaces the quoted form alone is not trusted");
  assert.deepEqual(outcome(id("ja", "猫"), "j3")?.[0], "right", "the passage's named form stands in the rebuild");
  assert.deepEqual(h.store.aliases(id("ja", "猫")), ["ネコ"], "the marked spelling is saved; the unmarked ねこ is not");
  assert.deepEqual([h.store.aliases(id("de", "essen")), h.store.aliases(id("ko", "물"))], [[], []], "a right form the extractor does not mark is no spelling");
  await run("pt", [...dictoglossPose(7, dictoglossPayload([{ id: id("pt", "a casa") }, { id: id("pt", "a mesa") }], "A casa é pequena. A mesa é grande.", "pt")),
    dictoglossSubmit("p1", 7, { status: "answered", rebuild: "A mesa é grande.", listens: 2 }), ...dictoglossConclude(7)]);
  assert.deepEqual(outcome(id("pt", "a casa"), "p1"), ["wrong", "(left out of the rebuild)"], "a left-out word is the code's miss, as before");
  assert.deepEqual(outcome(id("pt", "a mesa"), "p1")?.[0], "right");
});
