// Where a text holds a word or a named form: wordSpans, formSpans, the word-list runs and wordsProblem.
import assert from "node:assert/strict";
import { it } from "node:test";
import { formRunSpans, formSpans, holdsForm, holdsWord, wordRunSpans, wordSpans, wordsProblem } from "../../../src/repository/words/word-match.ts";

it("wordSpans gives the character ranges in the original text where a key stands, a word with a space inside in a script without spaces and a paired phrase's parts included, and none for a key not there", () => {
  const at = (text: string, keys: string[], language: string) => wordSpans(text, keys, language).map(span => text.slice(span.start, span.end));
  const passage = "上周我和朋友去了上海。我们参观了博物馆。我要了一碗羊肉面，不要香菜。";
  assert.deepEqual(wordSpans(passage, ["博物馆"], "zh"), [{ start: 16, end: 19 }]);
  assert.deepEqual(at(passage, ["博物馆"], "zh"), ["博物馆"]);
  assert.deepEqual(at("我要了羊肉 面。", ["羊肉面"], "zh"), ["羊肉 面"], "spaces are ignored in a script written without them");
  assert.deepEqual(at("他一到家就睡觉。", ["一…就"], "zh"), ["一", "就"], "a paired phrase gives its parts");
  assert.deepEqual(at(passage, ["咖啡"], "zh"), [], "a key not in the text");
  assert.deepEqual(at("我们参观了博物馆，又参观了公园。", ["参观"], "zh"), ["参观", "参观"], "each place the word stands");
  assert.deepEqual(at("Wir gehen ins Café. Das Cafe ist voll.", ["café"], "de"), ["Café"], "an accent variant is another word");
  assert.deepEqual(at("Wir essen Eis. Das Eiscafé ist voll.", ["eis"], "de"), ["Eis"], "in a script written with spaces a key is whole words");
  assert.deepEqual(at("Ich mag Ice  Cream sehr.", ["ice cream"], "de"), ["Ice  Cream"], "a key of two words across two spaces");
  assert.deepEqual(at("Er kommt, sobald er kann.", ["kommt…sobald"], "de"), ["kommt", "sobald"]);
  assert.deepEqual(at("ÉCOLE et école", ["école"], "fr"), ["ÉCOLE", "école"], "case is ignored");
  assert.deepEqual(at("a café here", ["café"], "fr"), ["café"], "a decomposed accent keeps its mark inside the range");
});

it("wordSpans sits on the right letters when markFold drops a mark inside or after the word: a tatweel, Arabic vowel marks, a stress mark and a zero-width joiner, and an accent variant is not the word", () => {
  const at = (text: string, keys: string[], language: string) => wordSpans(text, keys, language).map(span => text.slice(span.start, span.end));
  assert.deepEqual(at("هذا بيت كـبير جدا", ["كبير"], "ar"), ["كـبير"]);
  assert.deepEqual(at("أَكَلَ الخبز", ["أكل"], "ar"), ["أَكَلَ"]);
  assert.deepEqual(at("Это за́мок, а не дом.", ["замок"], "ru"), ["за́мок"]);
  assert.deepEqual(at("यह कि‍ताब है।", ["किताब"], "hi"), ["कि‍ताब"]);
  assert.deepEqual(at("माँ घर में हैं।", ["माँ"], "hi"), ["माँ"], "a vowel sign and a nasal mark are letters");
  assert.deepEqual(at("Wir gehen ins Café. Das Cafe ist voll.", ["café"], "de"), ["Café"], "Cafe is not café");
});

it("holdsForm and formSpans find a named form as it stands in the text, whole words in a script written with spaces and anywhere in one written without them; split parts stand in either order within one sentence", () => {
  const at = (text: string, form: string, language: string) => formSpans(text, form, language).map(span => text.slice(span.start, span.end));
  assert.equal(holdsForm("Ich esse ihn jetzt.", "esse", "de"), true);
  assert.equal(holdsForm("Ich essen ihn jetzt.", "esse", "de"), false, "whole words");
  assert.equal(holdsForm("Ich wohne in einem Haus.", "einem Haus", "de"), true);
  assert.equal(holdsForm("Sie जाती हैं घर।", "जाती हैं", "hi"), true, "a run of words");
  assert.equal(holdsForm("私は毎日ご飯を食べます。", "食べます", "ja"), true, "a substring in a script written without spaces");
  assert.equal(holdsForm("Ich kaufe heute ein.", "kaufe … ein", "de"), true);
  assert.equal(holdsForm("Ich kaufe heute ein.", "kaufe...ein", "de"), true, "any gap marker");
  assert.equal(holdsForm("Me levanto temprano.", "me … levanto", "es"), true);
  assert.equal(holdsForm("Levanto-me cedo.", "me … levanto", "pt"), true, "either order");
  assert.equal(holdsForm("Ich kaufe. Ein Haus.", "kaufe … ein", "de"), false, "parts in two sentences");
  assert.equal(holdsForm("他就一到家。", "一…就", "zh"), true, "either order for a named form");
  assert.equal(holdsWord("他就一到家", ["一…就"], "zh"), false, "a saved key keeps its order");
  assert.equal(holdsForm("Er ist schon da.", "schön", "de"), false, "exact letters after markFold");
  assert.deepEqual(at("Ich kaufe heute ein.", "kaufe … ein", "de"), ["kaufe", "ein"], "both parts");
  assert.deepEqual(at("Levanto-me cedo. Me levanto tarde.", "me … levanto", "pt"), ["Levanto", "me", "Me", "levanto"], "each sentence that holds both parts");
  assert.deepEqual(at("Ich kaufe. Ein Haus.", "kaufe … ein", "de"), []);
  assert.deepEqual(at("Ich esse ihn jetzt.", "esse", "de"), ["esse"]);
  assert.deepEqual(at("私は猫とねこが好き。", "ねこ", "ja"), ["ねこ"]);
});

// In a script written without spaces, a text that carries its words is matched by runs of up to four
// whole words, as the hinge text is.
it("wordsProblem passes a word list that gives the text in order, whitespace dropped, and refuses a missing or wrong one", () => {
  assert.equal(wordsProblem("他是中国人。", ["他", "是", "中国人", "。"]), null);
  assert.equal(wordsProblem("我要了羊肉 面。", ["我", "要", "了", "羊肉", "面", "。"]), null, "whitespace in the text is dropped");
  assert.equal(wordsProblem("他是中国人。", undefined), "missing");
  assert.equal(wordsProblem("他是中国人。", ["他", "是", "中国人"]), "mismatch", "punctuation left out");
  assert.equal(wordsProblem("他是中国人。", ["他", "是", "中国", "人", "人", "。"]), "mismatch", "a word added");
  assert.equal(wordsProblem("他是中国人。", ["是", "他", "中国人", "。"]), "mismatch", "out of order");
  assert.equal(wordsProblem("他是中国人。", "他 是 中国人 。"), "mismatch", "not a list");
  assert.equal(wordsProblem("他是中国人。", ["他", "", "是中国人。"]), "mismatch", "a blank word");
});

it("wordRunSpans finds a key as a run of up to four whole words and gives its place in the text", () => {
  const at = (text: string, words: string[], keys: string[], language = "zh") => wordRunSpans(text, words, keys, language).map(span => text.slice(span.start, span.end));
  assert.deepEqual(at("他是中国人。", ["他", "是", "中国人", "。"], ["中国"]), [], "中国 inside the word 中国人 is not there");
  assert.deepEqual(at("他是中国人。", ["他", "是", "中国", "人", "。"], ["中国"]), ["中国"]);
  assert.deepEqual(wordRunSpans("他是中国人。", ["他", "是", "中国", "人", "。"], ["中国"], "zh"), [{ start: 2, end: 4 }]);
  assert.deepEqual(at("我要了羊肉 面。", ["我", "要", "了", "羊肉", "面", "。"], ["羊肉面"]), ["羊肉 面"], "a run of two words is one word");
  assert.deepEqual(at("他一到家就睡。", ["他", "一", "到", "家", "就", "睡", "。"], ["一…就"]), ["一", "就"], "a paired phrase's parts in order");
  assert.deepEqual(at("他就睡，一到家。", ["他", "就", "睡", "，", "一", "到", "家", "。"], ["一…就"]), [], "order kept");
  assert.deepEqual(at("我们参观了博物馆，又参观了公园。", ["我们", "参观", "了", "博物馆", "，", "又", "参观", "了", "公园", "。"], ["参观"]), ["参观", "参观"]);
  assert.deepEqual(at("日本人です。", ["日本人", "です", "。"], ["日本"], "ja"), []);
  assert.deepEqual(at("abcde", ["a", "b", "c", "d", "e"], ["abcde"]), [], "a run is at most four words");
  assert.deepEqual(at("中国，人", ["中国", "，", "人"], ["中国人"]), [], "punctuation breaks a run");
});

it("wordRunSpans compares a word run by markFold, so an Arabic word list written with vowel marks finds the bare saved word", () => {
  const text = "كَتَبَ الوَلَدُ الدَّرْسَ.";
  const at = (keys: string[]) => wordRunSpans(text, ["كَتَبَ", "الوَلَدُ", "الدَّرْسَ", "."], keys, "ar").map(span => text.slice(span.start, span.end));
  assert.deepEqual(at(["كتب"]), ["كَتَبَ"]);
  assert.deepEqual(at(["الولد الدرس"]), ["الوَلَدُ الدَّرْسَ"], "a run of two words");
  assert.deepEqual(at(["كاتب"]), [], "another word is not found");
});

it("formRunSpans finds a named form by word runs, a split one with its parts in either order in one sentence", () => {
  const at = (text: string, words: string[], form: string) => formRunSpans(text, words, form, "zh").map(span => text.slice(span.start, span.end));
  assert.deepEqual(at("他是中国人。", ["他", "是", "中国人", "。"], "中国人"), ["中国人"]);
  assert.deepEqual(at("他是中国人。", ["他", "是", "中国人", "。"], "中国"), []);
  assert.deepEqual(at("他就一到家。", ["他", "就", "一", "到", "家", "。"], "一…就"), ["就", "一"], "either order for a named form");
  assert.deepEqual(at("他一到。家就睡。", ["他", "一", "到", "。", "家", "就", "睡", "。"], "一…就"), [], "parts in two sentences");
});
