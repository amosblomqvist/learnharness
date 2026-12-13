import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	COMPANION_FIXED_VOICE_LINES,
	DEFAULT_LOCAL_TTS_PREFS,
	EDGE_NEURAL_VOICES,
	KOKORO_CURATED_VOICES,
	StreamingSpeechChunker,
	detectSpeechLocale,
	extractAssistantSpeechText,
	getCompanionBubbleVoiceUrl,
	sanitizeTextForSpeech,
	splitSpokenText,
	type LhViewMessage,
} from "../src/core/index.ts";

describe("local TTS core sanitizer", () => {
	it("exposes expected defaults matching confirmed user decisions", () => {
		assert.equal(DEFAULT_LOCAL_TTS_PREFS.enabled, true);
		assert.equal(DEFAULT_LOCAL_TTS_PREFS.autoReadStream, true);
		assert.equal(DEFAULT_LOCAL_TTS_PREFS.readBubbles, true);
		assert.equal(DEFAULT_LOCAL_TTS_PREFS.engine, "edge-neural");
		assert.equal(DEFAULT_LOCAL_TTS_PREFS.skipCodeAndMath, false);
		assert.ok(EDGE_NEURAL_VOICES.some((v) => v.id === "zh-CN-XiaoyiNeural" && v.recommended));
		assert.ok(KOKORO_CURATED_VOICES.some((v) => v.id === "zf_001" && v.recommended));
	});

	it("maps fixed companion bubble lines to pre-rendered static MP3 URLs and leaves dynamic lines live", () => {
		assert.equal(COMPANION_FIXED_VOICE_LINES.length, 23);
		assert.equal(
			getCompanionBubbleVoiceUrl("学累了可以眨眨眼放松一下，再继续攻克下一题～"),
			"/companion/teacher/voices/tap_1.mp3",
		);
		assert.equal(
			getCompanionBubbleVoiceUrl("太棒了！这一步抓得非常准！"),
			"/companion/teacher/voices/praise_0.mp3",
		);
		assert.equal(getCompanionBubbleVoiceUrl("哇，已经 5 连胜了！手感火热，继续冲！"), null);
	});

	it("replaces fenced code blocks and display math with short cues by default", () => {
		const md = [
			"先看这段示例代码：",
			"```ts",
			"const sum = (a: number, b: number) => a + b;",
			"```",
			"它的数学表达是：",
			"$$",
			"f(x) = \\sum_{i=1}^n x_i",
			"$$",
			"非常简洁！",
		].join("\n");

		const out = sanitizeTextForSpeech(md);
		assert.match(out, /先看这段示例代码/);
		assert.match(out, /请看屏幕上的代码/);
		assert.match(out, /请看这个公式/);
		assert.match(out, /非常简洁/);
		assert.doesNotMatch(out, /const sum/);
		assert.doesNotMatch(out, /\\sum/);
	});

	it("uses English cues in English prose and omits blocks when skipCodeAndMath=true", () => {
		const md = "Look at this snippet:\n```python\nprint('hi')\n```\nAnd the formula:\n$$E = mc^2$$\nDone.";
		const withHints = sanitizeTextForSpeech(md);
		assert.match(withHints, /See the code on screen/);
		assert.match(withHints, /See the formula on screen/);
		assert.doesNotMatch(withHints, /print/);

		const skipped = sanitizeTextForSpeech(md, { skipCodeAndMath: true });
		assert.doesNotMatch(skipped, /See the code on screen/);
		assert.doesNotMatch(skipped, /See the formula on screen/);
		assert.match(skipped, /Look at this snippet/);
		assert.match(skipped, /Done/);
	});

	it("strips markdown syntax, links, URLs, emojis, while keeping short inline code and humanizing inline LaTeX", () => {
		const md = [
			"## 核心概念 ✨",
			"- 使用 `useState` 来管理状态，详见 [React 文档](https://react.dev/learn)。",
			"- 当 $\\frac{a}{b} = c \\times d$ 时，结果成立！",
			"> 访问 https://example.com/raw-url 了解更多。",
		].join("\n");

		const out = sanitizeTextForSpeech(md);
		assert.match(out, /核心概念/);
		assert.match(out, /useState/);
		assert.match(out, /React 文档/);
		assert.match(out, /a 除以 b 等于 c 乘以 d/);
		assert.doesNotMatch(out, /https?:\/\//);
		assert.doesNotMatch(out, /##/);
		assert.doesNotMatch(out, /✨/);
		assert.doesNotMatch(out, /\\frac/);
	});

	it("detects locale accurately", () => {
		assert.equal(detectSpeechLocale("今天我们学习线性代数。"), "zh");
		assert.equal(detectSpeechLocale("Let us derive Bayes theorem step by step."), "en");
	});

	it("extracts assistant speech text from text and tool-send_to_user parts", () => {
		const msg: LhViewMessage = {
			id: "a1",
			role: "assistant",
			parts: [
				{ type: "reasoning", text: "internal thought should not be spoken" },
				{ type: "text", text: "第一步，画出受力分析图。" },
				{ type: "tool-send_to_user", input: { text: "注意摩擦力的方向！" } },
			],
		};
		const text = extractAssistantSpeechText(msg);
		assert.match(text, /第一步，画出受力分析图/);
		assert.match(text, /注意摩擦力的方向/);
		assert.doesNotMatch(text, /internal thought/);
	});
});

describe("StreamingSpeechChunker", () => {
	it("emits sentences incrementally on strong punctuation and remains idempotent", () => {
		const chunker = new StreamingSpeechChunker();

		assert.deepEqual(chunker.push("你好"), []);
		assert.deepEqual(chunker.push("你好，我是伴学"), []);

		const first = chunker.push("你好，我是伴学老师。今天我们");
		assert.deepEqual(first, ["你好，我是伴学老师。"]);

		// Re-pushing the exact same string emits nothing
		assert.deepEqual(chunker.push("你好，我是伴学老师。今天我们"), []);

		const second = chunker.push("你好，我是伴学老师。今天我们来看微积分！下一段");
		assert.deepEqual(second, ["今天我们来看微积分！"]);

		const tail = chunker.flush();
		assert.deepEqual(tail, ["下一段"]);
		assert.deepEqual(chunker.flush(), []);
	});

	it("splits long clauses early on weak punctuation to reduce first-audio latency", () => {
		const chunker = new StreamingSpeechChunker();
		const longClause =
			"在理解反向传播算法之前，我们需要先把链式法则在复合函数求导里的几何意义彻底梳理清楚，这样后面的梯度计算就一目了然了";
		const chunks = chunker.push(longClause);
		assert.ok(chunks.length >= 1, "should emit first long clause before sentence-ending punctuation");
		assert.ok(chunks[0]!.length >= 32);

		const rest = chunker.flush();
		assert.ok(rest.length >= 1);
	});

	it("holds back unclosed code fences until closed, then emits cue cleanly", () => {
		const chunker = new StreamingSpeechChunker();
		const s1 = "下面看代码：\n```js\nfunction add(a, b) {\n  return a + b;";
		const c1 = chunker.push(s1);
		assert.deepEqual(c1, ["下面看代码："]);

		// Still unclosed fence -> nothing emitted
		const s2 = s1 + "\n}";
		assert.deepEqual(chunker.push(s2), []);

		// Now fence closes and text continues
		const s3 = s2 + "\n```\n这段函数很简单。";
		const c3 = chunker.push(s3);
		assert.deepEqual(c3, ["请看屏幕上的代码。", "这段函数很简单。"]);
	});

	it("does not split English decimals like 3.14 as sentence boundaries", () => {
		const chunker = new StreamingSpeechChunker();
		const s1 = "Pi is approximately 3.14 in everyday math";
		assert.deepEqual(chunker.push(s1), []);
		const s2 = s1 + ". Next we compute area.";
		const emitted = chunker.push(s2);
		assert.equal(emitted.length, 2);
		assert.equal(emitted[0], "Pi is approximately 3.14 in everyday math.");
		assert.equal(emitted[1], "Next we compute area.");
	});

	it("splits overlong text cleanly with splitSpokenText", () => {
		const text = "这是一段非常长而且中间没有句号但是有逗号的测试文本，".repeat(6);
		const parts = splitSpokenText(text, 80);
		assert.ok(parts.length >= 2);
		for (const p of parts) {
			assert.ok(p.length <= 80);
		}
	});
});
