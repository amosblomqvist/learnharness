import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("PCM worklet flushes a short final frame exactly once, after full frames", () => {
	const messages: { type: string; buffer?: Int16Array }[] = [];
	class WorkletProcessor {
		port = {
			onmessage: (_event: { data: { type: string } }) => {},
			postMessage: (message: { type: string; buffer?: Int16Array }) => messages.push(message),
		};
	}
	let Processor!: new () => WorkletProcessor & { process(inputs: Float32Array[][]): boolean };
	runInNewContext(readFileSync(new URL("../public/worklets/pcm-capture.js", import.meta.url), "utf8"), {
		AudioWorkletProcessor: WorkletProcessor,
		Int16Array,
		registerProcessor(name: string, Constructor: typeof Processor) {
			assert.equal(name, "pcm-capture"); Processor = Constructor;
		},
	});
	const processor = new Processor();
	processor.process([[new Float32Array(2048).fill(0.5)]]);
	processor.process([[new Float32Array([-1, 0, 1])]]);
	processor.port.onmessage({ data: { type: "flush" } });
	processor.port.onmessage({ data: { type: "flush" } });
	assert.equal(processor.process([[new Float32Array([1])]]), false);
	const outputs = messages.filter(message => message.type !== "level");
	assert.deepEqual(outputs.map(message => message.type), ["audio", "audio", "flushed"]);
	assert.equal(outputs[0]!.buffer!.length, 2048);
	assert.equal(outputs[0]!.buffer![0], 16383);
	assert.deepEqual([...outputs[1]!.buffer!], [-32768, 0, 32767]);
});

test("PCM worklet acknowledges a flush with no pending frame and stops processing", () => {
	const messages: { type: string; buffer?: Int16Array }[] = [];
	class WorkletProcessor {
		port = {
			onmessage: (_event: { data: { type: string } }) => {},
			postMessage: (message: { type: string; buffer?: Int16Array }) => messages.push(message),
		};
	}
	let Processor!: new () => WorkletProcessor & { process(inputs: Float32Array[][]): boolean };
	runInNewContext(readFileSync(new URL("../public/worklets/pcm-capture.js", import.meta.url), "utf8"), {
		AudioWorkletProcessor: WorkletProcessor,
		Int16Array,
		registerProcessor(name: string, Constructor: typeof Processor) {
			assert.equal(name, "pcm-capture"); Processor = Constructor;
		},
	});
	const processor = new Processor();
	processor.port.onmessage({ data: { type: "flush" } });
	processor.port.onmessage({ data: { type: "flush" } });
	assert.equal(processor.process([[new Float32Array([1])]]), false);
	assert.deepEqual(messages.map(message => message.type), ["flushed"]);
	assert.equal(messages[0]!.buffer, undefined);
});
