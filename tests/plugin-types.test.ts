import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";

interface ContractFixture {
	readonly file: string;
	readonly name: string;
	readonly assertOutput?: (output: string) => void;
	readonly source: string;
}

const FIXTURES: readonly ContractFixture[] = [
	{
		file: "core.mts",
		name: "generated plugin API declarations are portable and usable as type-only imports",
		assertOutput(output) {
			assert.ok(fs.existsSync(path.join(output, "src", "core", "plugins.d.ts")));
			assert.equal(fs.existsSync(path.join(output, "src", "server")), false, "No server implementation is part of the API tree");
		},
		source: `
import type { PluginBackendContext, PluginFrontendContext, PluginActionShortcut, PluginSelection, PluginSelectionAction, PluginAgentTool, PluginMarkdownProps, PluginBadgeProps, GraphNode, GraphSnapshot } from "./api/index.d.ts";
declare const backend: PluginBackendContext;
declare const frontend: PluginFrontendContext;
declare const container: HTMLElement;
const markdownProps: PluginMarkdownProps = { text: "**Host rendering**" };
const markdown = frontend.ui.mountMarkdown(container, markdownProps, { signal: frontend.signal });
markdown.update({ text: "Replacement" });
markdown.dispose();
// @ts-expect-error Markdown source is a string, not a React element or arbitrary data.
frontend.ui.mountMarkdown(container, { text: 123 }, { signal: frontend.signal });
// @ts-expect-error Every renderer requires an explicit mount lifetime.
frontend.ui.mountMarkdown(container, markdownProps);
// @ts-expect-error Static rendering exposes no streaming or interactive-control options.
markdown.update({ streaming: true });
const badgeProps: PluginBadgeProps = { text: "Tests passed", color: "var(--plugin-accent)" };
const badge = frontend.ui.mountBadge(container, badgeProps, { signal: frontend.signal });
badge.update({ text: "Anything", color: "#123456" });
badge.update({ color: undefined });
badge.dispose();
frontend.ui.mountBadge(container, { text: "Neutral" }, { signal: frontend.signal });
// @ts-expect-error Badge text is required.
frontend.ui.mountBadge(container, { color: "red" }, { signal: frontend.signal });
// @ts-expect-error Badge content is plain text.
badge.update({ text: document.createElement("span") });
// @ts-expect-error A badge has one color with an automatic tint, not separate background control.
badge.update({ background: "red" });
// @ts-expect-error Badges do not interpret grades or statuses.
badge.update({ status: "correct" });
// @ts-expect-error Widget mounts require a lifetime.
frontend.ui.mountBadge(container, { text: "Missing lifetime" });
const stop = backend.handle("test", async () => backend.learning.listSessions());
backend.registerInstructions({ agents: ["teacher", "practice"], text: "Use the example tool when asked." });
backend.registerTools({ agents: ["teacher"], create: context => [{
  name: "example_echo", label: "Echo", description: "Echo a fixture", parameters: {type:"object", properties:{}},
  execute: async () => ({content:[{type:"text", text:context.chatId}], details:{agent:context.agent}})
}] });
frontend.registerCodeBlock({ language:"example", mount:(el, block) => { el.textContent=block.source; void block.signal; } });
frontend.registerToolRenderer({ toolName:"example_echo", mount:(el, tool) => { el.textContent=tool.state; void tool.result?.content; void tool.background?.taskId; } });
backend.workers.register({ id:"note", instructions:"Write a note", resultSchema:{type:"string"}, validateResult:(result, task)=>{ void result; void task.input; } });
const task = backend.workers.start("note", {requestId:"source:chunk:1", input:{source:"fixture"}, prompt:"Write it", model:{provider:"fixture", id:"fixture"}, purpose:"background", maxTurns:3});
const outcome = await backend.workers.wait(task.id);
if (outcome.status === "succeeded") {
  // @ts-expect-error result is validated JSON, not an untyped property bag
  outcome.result.foo;
} else outcome.error.code;
backend.registerTools({ agents:["teacher"], create:context=>[backend.createBackgroundTool(context, {
  name:"example_worker", label:"Example", description:"Example", parameters:{type:"object", properties:{}}, workerId:"note",
  prepare:()=>({input:null, prompt:"Write it", model:{provider:"fixture", id:"fixture"}, maxTurns:3}),
  format:outcome=>({text:outcome.status === "succeeded" ? "Ready" : outcome.error.message})
})] });
// Omission and explicit undefined both mean no turn-count limit.
backend.workers.start("note", {requestId:"unbounded", input:null, prompt:"Write it", model:{provider:"fixture", id:"fixture"}, purpose:"background"});
backend.workers.start("note", {requestId:"undefined-budget", input:null, prompt:"Write it", model:{provider:"fixture", id:"fixture"}, purpose:"background", maxTurns:undefined});
// @ts-expect-error an explicit turn cap must be numeric
backend.workers.start("note", {requestId:"invalid-budget", input:null, prompt:"Write it", model:{provider:"fixture", id:"fixture"}, purpose:"background", maxTurns:"4"});
const snapshot: GraphSnapshot = backend.learning.graph();
const node: GraphNode | undefined = backend.learning.readGraphFile("nodes.jsonl")[0];
// @ts-expect-error A typed graph ledger is not an unvalidated arbitrary record.
const wrong: number = node?.statement;
void [snapshot, node, wrong];
frontend.registerView({ id: "view", name: "View", mount: (el) => { el.textContent = "Plugin"; return () => el.replaceChildren(); } });
const shortcut: PluginActionShortcut = { scope: { sessions: ["teaching", "practice"], views: ["board"] }, defaultBinding: "mod+shift+d" };
frontend.registerAction({ id:"draw", name:"Draw", shortcut, run(context) {
  if (context.placement === "keyboard") {
    if (context.surface === "session") {
      const draft: string = context.view.composer.text;
      // @ts-expect-error Session view data stays readonly through keyboard invocation.
      context.view.composer.text = "mutated";
      void [draft, context.surfaceTarget, context.kind];
    } else if (context.surface === "plugin-view") void [context.pluginId, context.viewId];
    else {
      const pathname: string = context.pathname;
      // @ts-expect-error Other-page keyboard context must not fabricate a session.
      context.sessionId;
      void pathname;
    }
  }
} });
frontend.registerAction({ id:"global", name:"Global", shortcut: { scope:"app" }, run() {} });
frontend.placeAction({ id:"legacy-placement", actionId:"global", location:"sidebar" });
const selectionAction: PluginSelectionAction = {
  id:"inspect", name:"Inspect", visible: selection => selection.kind === "teaching",
  disabledLabel: selection => selection.text.length > 200 ? "Shorten selection" : null,
  async run(selection: PluginSelection) {
    const id: string = selection.source.messageId;
    await frontend.call("inspect", { id, text: selection.text, selector: selection.selector });
    if (selection.signal.aborted) return;
    frontend.ui.openSidePanel(selection.surfaceTarget, { title:"Inspect", content: container }, { signal: selection.signal });
    // @ts-expect-error No live DOM selection range.
    selection.range;
    // @ts-expect-error Quote metadata is readonly.
    selection.selector.start = 0;
    // @ts-expect-error Source identity is readonly.
    selection.source.messageId = "different";
    // @ts-expect-error No wholesale session view in the selection contract.
    selection.view;
  }
};
const unregisterSelection = frontend.registerSelectionAction(selectionAction);
frontend.refreshActions(); unregisterSelection();
// @ts-expect-error Selection predicates must be synchronous.
frontend.registerSelectionAction({ id:"bad", name:"Bad", visible:async () => true, run() {} });
// @ts-expect-error No result-controlled keep-open behavior.
frontend.registerSelectionAction({ id:"bad", name:"Bad", run: () => false });
// @ts-expect-error No implicit global scope.
const missingScope: PluginActionShortcut = { defaultBinding:"mod+j" };
// @ts-expect-error Only native session kinds are accepted.
const wrongScope: PluginActionShortcut = { scope:{ sessions:["quiz"] } };
void [missingScope, wrongScope];
const input: PluginAgentTool = { kind: "input", name: "ask", description: "Ask", parameters: {type:"string"} };
// @ts-expect-error Input tools must not silently ignore an execute callback.
const invalid: PluginAgentTool = { kind: "input", name: "ask", description: "Ask", parameters: {type:"string"}, execute: async () => ({content:[], details:null}) };
void [stop, input, invalid];
`,
	},
	{
		file: "document.mts",
		name: "generated public document API accepts only Files and optional caller cancellation",
		source: `
import type { PluginBackendContext, PluginFrontendContext } from "./api/index.d.ts";
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type ExactHelper = Assert<Equal<keyof PluginFrontendContext["documents"], "toMarkdown">>;
type ExactAsyncShape = Assert<Equal<PluginFrontendContext["documents"]["toMarkdown"],
  (file: File, options?: { signal?: AbortSignal }) => Promise<{ name: string; markdown: string; notices: string[] }>>>;
type FrontendOnly = Assert<Equal<"toMarkdown" extends keyof PluginBackendContext["documents"] ? true : false, false>>;
declare const frontend: PluginFrontendContext;
declare const backend: PluginBackendContext;
const file = new File(["UTF-8 text"], "notes.anything", { type: "application/octet-stream" });
const pending = frontend.documents.toMarkdown(file);
const withOptions = frontend.documents.toMarkdown(file, {});
const withSignal = frontend.documents.toMarkdown(file, { signal: new AbortController().signal });
const result = await withSignal;
const name: string = result.name;
const markdown: string = result.markdown;
const notices: string[] = result.notices;
// @ts-expect-error Conversion is asynchronous, not a synchronous result.
const immediate: { name: string; markdown: string; notices: string[] } = pending;
// @ts-expect-error The documents context member is readonly.
frontend.documents = frontend.documents;
// @ts-expect-error Strings and filesystem paths are not uploaded Files.
frontend.documents.toMarkdown("/tmp/notes.txt");
// @ts-expect-error Blobs are not browser Files.
frontend.documents.toMarkdown(new Blob(["text"]));
// @ts-expect-error URLs are not uploaded Files.
frontend.documents.toMarkdown(new URL("https://example.invalid/notes.txt"));
// @ts-expect-error No path option.
frontend.documents.toMarkdown(file, { path: "/tmp/notes.txt" });
// @ts-expect-error No URL option.
frontend.documents.toMarkdown(file, { url: "https://example.invalid/notes.txt" });
// @ts-expect-error Cancellation accepts an AbortSignal, not an AbortController.
frontend.documents.toMarkdown(file, { signal: new AbortController() });
// @ts-expect-error No structured error outcome or public error code.
result.error.code;
// @ts-expect-error No toMarkdown helper on the backend context.
backend.documents.toMarkdown;
void [pending, withOptions, name, markdown, notices, immediate];
`,
	},
	{
		file: "grading.mts",
		name: "portable public SDK supports typed generic grading without exposing host authority or presentation policy",
		assertOutput(output) {
			assert.equal(fs.existsSync(path.join(output, "src/server")), false);
		},
		source: `
import { Type } from "typebox";
import type {
  JsonValue, PluginBackendContext, PluginFrontendContext, PluginQuestionAnswer,
  PluginQuestionAnswerValidationContext, PluginQuestionGradingContext,
  PluginQuestionGradingOutcome, PluginQuestionRenderer, PluginQuestionTypeDefinition,
} from "./api/index.d.ts";
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type OutcomeIsGeneric = Assert<Equal<PluginQuestionGradingOutcome, { result: JsonValue } | { error: string }>>;
type AnswerHasOptionalOutcome = Assert<Equal<PluginQuestionAnswer["grading"], PluginQuestionGradingOutcome | undefined>>;
type GraderHasExactShape = Assert<Equal<PluginQuestionTypeDefinition["gradeAnswer"],
  ((context: PluginQuestionGradingContext<unknown, unknown>) => JsonValue | Promise<JsonValue>) | undefined>>;
type ContextAddsOnlySignal = Assert<Equal<keyof PluginQuestionGradingContext,
  keyof PluginQuestionAnswerValidationContext | "signal">>;
type AnsweredProps = Parameters<NonNullable<PluginQuestionRenderer["mountAnswered"]>>[1];
type RendererReceivesOutcome = Assert<Equal<AnsweredProps["grading"], PluginQuestionGradingOutcome | undefined>>;
type AnsweredHeaderIsOptionalElement = Assert<Equal<AnsweredProps["headerContainer"], HTMLElement | undefined>>;
type AnsweredHeaderIsOptional = Assert<Equal<{} extends Pick<AnsweredProps, "headerContainer"> ? true : false, true>>;
type QuestionProps = Parameters<NonNullable<PluginQuestionRenderer["mountQuestion"]>>[1];
type EditorProps = Parameters<PluginQuestionRenderer["mountAnswerEditor"]>[1];
type QuestionHasNoHeader = Assert<Equal<Extract<"headerContainer", keyof QuestionProps>, never>>;
type EditorHasNoHeader = Assert<Equal<Extract<"headerContainer", keyof EditorProps>, never>>;
declare const backend: PluginBackendContext;
declare const frontend: PluginFrontendContext;
const questionSchema = Type.Object({ expected: Type.Integer() });
const answerSchema = Type.Object({ value: Type.Integer() });
const definition: PluginQuestionTypeDefinition<typeof questionSchema, typeof answerSchema> = {
  id: "generic-grade", label: "Generic grade", contractVersion: 1, showThinking: false,
  questionSchema, answerSchema,
  probe: { toolName: "generic_grade_probe", description: "Ask a graded question" },
  validateAnswer(context) { const value: number = context.answer.value; void value; return undefined; },
  async gradeAnswer(context) {
    const expected: number = context.input.payload.expected;
    const value: number = context.answer.value;
    const signal: AbortSignal = context.signal;
    const validation: PluginQuestionAnswerValidationContext<{ expected: number }, { value: number }> = context;
    void [context.chatId, context.questionId, context.variant, context.contractVersion, validation];
    // @ts-expect-error The host-owned cancellation signal is readonly.
    context.signal = new AbortController().signal;
    // @ts-expect-error Typed answers are inferred from answerSchema.
    const wrong: string = context.answer.value;
    // @ts-expect-error Grading is not given a private history/turn controller.
    context.messages;
    signal.throwIfAborted();
    return { matched: value === expected, details: [false, null, 0, ""] };
  },
};
backend.registerQuestionType(definition);
const textQuestionSchema = Type.Object({ expected: Type.String(), attempts: Type.Integer() });
backend.registerQuestionType({
  id: "inline-sync-grade", label: "Inline sync", contractVersion: 1, showThinking: false,
  questionSchema: textQuestionSchema, answerSchema: Type.String(),
  probe: { toolName: "inline_sync_grade_probe", description: "Ask a typed text question" },
  gradeAnswer(context): JsonValue {
    type ExactAnswer = Assert<Equal<typeof context.answer, string>>;
    type ExactPayload = Assert<Equal<typeof context.input.payload, { expected: string; attempts: number }>>;
    const answer: string = context.answer;
    const expected: string = context.input.payload.expected;
    const attempts: number = context.input.payload.attempts;
    const result: JsonValue = { matched: answer === expected, attempts, details: [false, null, 0] };
    // @ts-expect-error Registration must infer a string answer, not any or number.
    const wrong: number = context.answer;
    // @ts-expect-error Only fields from the question schema are inferred.
    context.input.payload.missing;
    return result;
  },
});
backend.registerQuestionType({
  id: "inline-async-grade", label: "Inline async", contractVersion: 1, showThinking: false,
  questionSchema: textQuestionSchema, answerSchema: Type.String(),
  teach: { toolName: "inline_async_grade_teach", description: "Ask a typed text question" },
  async gradeAnswer(context): Promise<JsonValue> {
    type ExactAnswer = Assert<Equal<typeof context.answer, string>>;
    type ExactPayload = Assert<Equal<typeof context.input.payload, { expected: string; attempts: number }>>;
    const answer: string = context.answer;
    const expected: string = context.input.payload.expected;
    const attempts: number = context.input.payload.attempts;
    const signal: AbortSignal = context.signal;
    signal.throwIfAborted();
    const result: JsonValue = { matched: answer === expected, attempts, details: [false, null, 0] };
    // @ts-expect-error Async registration must also infer the exact string answer.
    const wrong: number = context.answer;
    // @ts-expect-error Async registration cannot widen the payload to arbitrary fields.
    context.input.payload.missing;
    return result;
  },
});
const falseDefinition: typeof definition = { ...definition, gradeAnswer: () => false };
const nullDefinition: typeof definition = { ...definition, gradeAnswer: async () => null };
const textDefinition: typeof definition = { ...definition, gradeAnswer: () => "plugin-owned result" };
backend.registerQuestionType(falseDefinition);
backend.registerQuestionType(nullDefinition);
backend.registerQuestionType(textDefinition);
const ungraded: PluginQuestionTypeDefinition<typeof questionSchema, typeof answerSchema> = {
  ...definition, gradeAnswer: undefined,
};
const success: PluginQuestionGradingOutcome = { result: false };
const nullSuccess: PluginQuestionGradingOutcome = { result: null };
const failure: PluginQuestionGradingOutcome = { error: "Plugin grading failed" };
// @ts-expect-error No host correctness/status vocabulary is required or accepted as an outcome envelope.
const status: PluginQuestionGradingOutcome = { status: "correct" };
// @ts-expect-error A grader returns JSON, not undefined.
const undefinedGrader: typeof definition = { ...definition, gradeAnswer: () => undefined };
// @ts-expect-error A grader cannot return a function.
const functionGrader: typeof definition = { ...definition, gradeAnswer: () => () => true };
// @ts-expect-error A grader cannot return a Date object.
const dateGrader: typeof definition = { ...definition, gradeAnswer: async () => new Date() };
// @ts-expect-error Validation stays synchronous; grading does not change its contract.
const asyncValidation: typeof definition = { ...definition, validateAnswer: async () => [] };
const renderer: PluginQuestionRenderer<{ expected: number }, { value: number }> = {
  id: "generic-grade", supportedContractVersions: [1],
  mountAnswerEditor(container, context) {
    // @ts-expect-error Header access is answered-only, not an editor capability.
    context.headerContainer;
    context.onChange({ status: "ready", value: { value: 0 } });
    return { update() {}, focus() { container.focus(); }, dispose() {} };
  },
  mountQuestion(_container, context) {
    // @ts-expect-error Header access is answered-only, not a question capability.
    context.headerContainer;
  },
  mountAnswered(container, context) {
    const header: HTMLElement | undefined = context.headerContainer;
    const badgeTarget: HTMLElement = context.headerContainer ?? container;
    badgeTarget.append(document.createElement("span"));
    void header;
    // @ts-expect-error The optional host-owned header capability is readonly.
    context.headerContainer = container;
    const answer: number = context.answer.value;
    const grading: PluginQuestionGradingOutcome | undefined = context.grading;
    if (grading && "result" in grading) {
      const result: JsonValue = grading.result;
      container.textContent = JSON.stringify(result); // Presentation is plugin-owned.
    } else if (grading) {
      const message: string = grading.error;
      container.textContent = message;
    }
    // @ts-expect-error The accepted outcome property is readonly.
    context.grading = { result: answer };
    // @ts-expect-error No built-in status is inferred from generic JSON.
    context.grading?.status;
  },
};
frontend.registerQuestionRenderer(renderer);
// @ts-expect-error No separate frontend assessment registration is added.
frontend.registerQuestionAssessment({ id: "generic-grade" });
// @ts-expect-error No public grading-job queue is added.
backend.gradingJobs;
void [ungraded, success, nullSuccess, failure, status, undefinedGrader, functionGrader, dateGrader, asyncValidation];
`,
	},
	{
		file: "problem.mts",
		name: "portable public SDK infers practice payload/submission schemas and exposes processing, not assessment authority",
		assertOutput(output) {
			assert.equal(fs.existsSync(path.join(output, "src/server")), false);
		},
		source: `
import { Type } from "typebox";
import type { PluginBackendContext, PluginFrontendContext, PluginProblemRenderer, PluginProblemInput, PluginProblemProcessingOutcome, PluginSubmission, PluginSubmissionTarget, JsonValue } from "./api/index.d.ts";
type Equal<A,B> = (<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2) ? true:false;
type Assert<T extends true> = T;
type GenericObservations = Assert<Equal<PluginProblemProcessingOutcome, {result:JsonValue}|{error:string}>>;
declare const backend: PluginBackendContext;
declare const frontend: PluginFrontendContext;
backend.registerProblemType({
  id:"code", label:"Code", contractVersion:1,
  tool:{toolName:"code_problem",description:"Pose a coding practice problem"},
  problemSchema:Type.Object({starter:Type.String(),expected:Type.Integer()}), submissionSchema:Type.String(),
  validateProblem(context) {const starter:string=context.input.payload.starter; void starter; return undefined;},
  validateSubmission(context) {
    type ExactSubmission = Assert<Equal<typeof context.submission,string>>;
    const expected:number=context.input.payload.expected;
    // @ts-expect-error Submission inference must not widen to any.
    const wrong:number=context.submission;
    // @ts-expect-error Only the problem payload's declared fields exist.
    context.input.payload.missing;
    return undefined;
  },
  async processSubmission(context) {
    const value:string=context.submission;
    const thinking:string=context.thinking;
    const signal:AbortSignal=context.signal;
    // @ts-expect-error The host owns cancellation.
    context.signal=new AbortController().signal;
    // @ts-expect-error Processing has no conclude capability.
    context.conclude({outcome:"solved"});
    // @ts-expect-error Private conversation/turn ownership is not exposed.
    context.messages;
    signal.throwIfAborted();
    return {passed:value.length>0,observations:[false,null,thinking]};
  },
});
const renderer:PluginProblemRenderer<{starter:string},string>={id:"code",supportedContractVersions:[1],
  mountSubmissionEditor(container,context){
    const starter:string=context.input.payload.starter;
    context.onChange({status:"ready",value:starter});
    // @ts-expect-error Header slots are submitted-presentation capabilities only.
    context.headerContainer;
    // @ts-expect-error Footer slots are submitted-presentation capabilities only.
    context.footerContainer;
    return {update(props){const active:boolean=props.active;void active;},focus(){container.focus();},dispose(){}};
  },
  mountSubmitted(container,context){
    const value:string=context.submission;
    const observations:PluginProblemProcessingOutcome|undefined=context.processing;
    const header:HTMLElement=context.headerContainer??container;
    // @ts-expect-error The host-owned submitted header reference is readonly.
    context.headerContainer=container;
    const footer:HTMLElement=context.footerContainer??container;
    // @ts-expect-error The host-owned submitted footer reference is readonly.
    context.footerContainer=container;
    footer.textContent="Observations";
    // @ts-expect-error No grading/correctness vocabulary is supplied.
    context.grading;
    header.textContent=value;void observations;
  },
};
frontend.registerProblemRenderer(renderer);
// @ts-expect-error All plugin poses must commit a model solution.
const missingSolution:PluginProblemInput={statement:"Code",mode:"composition",payload:{}};
const falseObservation:PluginProblemProcessingOutcome={result:false};
// @ts-expect-error The processing envelope does not assess correctness.
const verdict:PluginProblemProcessingOutcome={correct:true};
declare const target:Extract<PluginSubmissionTarget,{type:"plugin-problem-submission"}>;
type ExactChannels=Assert<Equal<typeof target.channels,readonly ["submission","thinking"]>>;
const intercepted:Extract<PluginSubmission,{type:"plugin-problem-submission"}>={type:"plugin-problem-submission",submission:"code",submissionImages:[],thinking:{text:"reasoning",images:[]}};
void [missingSolution,falseObservation,verdict,intercepted];
`,
	},
	{
		file: "question.mts",
		name: "packaged question SDK contracts support strict consumers without exposing host authority APIs",
		assertOutput(output) {
			assert.ok(fs.existsSync(path.join(output, "src/core/plugin-questions.d.ts")));
			assert.equal(fs.existsSync(path.join(output, "src/server")), false);
		},
		source: `
import { Type } from "typebox";
import type { PluginBackendContext, PluginFrontendContext, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionRenderer, PluginQuestionTypeDefinition, PluginQuestionGradingContext, PluginQuestionGradingOutcome } from "./api/index.d.ts";
declare const backend: PluginBackendContext;
declare const frontend: PluginFrontendContext;
const payload = Type.Object({ source: Type.String() });
const answer = Type.Union([Type.String(), Type.Null(), Type.Boolean(), Type.Integer()]);
const typed: PluginQuestionTypeDefinition<typeof payload, typeof answer> = {
  id: "example", label: "Example", contractVersion: 1, showThinking: false,
  questionSchema: payload, answerSchema: answer,
  probe: { toolName: "example_probe", description: "Ask an example" },
  validateQuestion(context) { const source: string = context.input.payload.source; void source; return undefined; },
  validateAnswer(context) { const value: string | null | boolean | number = context.answer; void value; return []; },
  async gradeAnswer(context) {
    const source: string = context.input.payload.source;
    const value: string | null | boolean | number = context.answer;
    const signal: AbortSignal = context.signal;
    const base: PluginQuestionGradingContext<{source:string}, string | null | boolean | number> = context;
    // @ts-expect-error Grading cancellation signal is readonly.
    context.signal = new AbortController().signal;
    void [source, value, signal, base]; return false;
  }
};
backend.registerQuestionType(typed);
backend.registerQuestionType({
  id: "example", label: "Example", contractVersion: 1, showThinking: false,
  questionSchema: payload, answerSchema: answer,
  teach: { toolName: "example_teach", description: "Ask a teaching example" },
  validateQuestion(context) { void [context.chatId, context.variant, context.contractVersion, context.input]; return []; },
  validateAnswer(context) { void [context.questionId, context.answer]; return undefined; }
});
const syncGrading: PluginQuestionTypeDefinition<typeof payload, typeof answer> = { ...typed, gradeAnswer(context) { return {source:context.input.payload.source, answer:context.answer}; } };
const gradingResult: PluginQuestionGradingOutcome = {result:null};
const gradingError: PluginQuestionGradingOutcome = {error:"Runner failed"};
// @ts-expect-error Grading must return JSON, not undefined.
const invalidGrading: PluginQuestionTypeDefinition = { ...typed, gradeAnswer: async () => undefined };
// @ts-expect-error Grading uses gradeAnswer; no separate assess hook exists on question definitions.
const grading: PluginQuestionTypeDefinition = { ...typed, assess: () => true };
// @ts-expect-error Refinements must be synchronous, not async grading stages.
const asynchronous: PluginQuestionTypeDefinition = { ...typed, validateAnswer: async () => undefined };
// @ts-expect-error showThinking is an explicit required contract property.
backend.registerQuestionType({ id: "missing-thinking", label: "Missing", contractVersion: 1, questionSchema: payload, answerSchema: answer, probe: {toolName:"missing_thinking", description:"Missing"} });
const renderer: PluginQuestionRenderer = {
  id: "example", supportedContractVersions: [1],
  async mountAnswerEditor(container, props) {
    const state: PluginQuestionAnswerState = {status:"ready", value:false};
    props.onChange(state);
    void [props.input.question, props.chatId, props.questionId, props.contractVersion, props.variant, props.signal];
    // @ts-expect-error Footer capability is answered-only.
    void props.footerContainer;
    const handle: PluginQuestionEditorHandle = {
      update({answer, active}) { void [answer, active]; },
      focus() { container.focus(); },
      handleKeyDown(key) { return key === "Tab" ? "handled" : "pass"; },
      async appendTranscript(text) { props.onChange({status:"unready", value:text}); },
      dispose() { container.replaceChildren(); }
    };
    return handle;
  },
  mountQuestion(container, props) { container.textContent = props.input.question; return () => container.replaceChildren(); },
  mountAnswered(container, props) {
    const grading: PluginQuestionGradingOutcome | undefined = props.grading;
    const footer: HTMLElement | undefined = props.footerContainer;
    // @ts-expect-error The generation-owned footer reference is readonly, not its DOM content.
    props.footerContainer = container;
    void footer;
    // @ts-expect-error Saved grading context is readonly.
    props.grading = {result:false};
    container.textContent = JSON.stringify([props.answer, grading]); return async () => container.replaceChildren();
  }
};
frontend.registerQuestionRenderer(renderer);
// @ts-expect-error Every renderer explicitly lists supported historical versions.
frontend.registerQuestionRenderer({id:"missing-support", mountAnswerEditor:renderer.mountAnswerEditor});
// @ts-expect-error An empty state cannot retain a draft value.
const empty: PluginQuestionAnswerState = {status:"empty", value:"draft"};
// @ts-expect-error Ready requires an explicit finite-JSON-shaped value.
const ready: PluginQuestionAnswerState = {status:"ready"};
// @ts-expect-error The SDK has no frontend assessment registration surface.
frontend.registerQuestionAssessment({id:"example"});
void [typed, grading, asynchronous, empty, ready, syncGrading, gradingResult, gradingError, invalidGrading];
`,
	},
	{
		file: "submission.mts",
		name: "portable submission SDK exposes readonly learner input and opaque native surfaces without backend hooks",
		assertOutput(output) {
			assert.ok(fs.existsSync(path.join(output, "src/core/plugin-submissions.d.ts")));
			assert.equal(fs.existsSync(path.join(output, "src/server")), false);
		},
		source: `
import type { PluginSubmission, PluginSubmissionContext, PluginSubmissionTarget, PluginSubmissionImages, PluginSubmissionOccurrence, PluginSubmissionInterceptor, PluginFrontendContext, PluginBackendContext, PluginActionContext } from "./api/index.d.ts";
import type { PluginSurfaceTarget, PluginSurfaceProps } from "./api/index.d.ts";
declare const frontend: PluginFrontendContext;
declare const backend: PluginBackendContext;
declare const target: PluginSubmissionTarget;
declare const input: PluginSubmission;
declare const context: PluginSubmissionContext;
const hook: PluginSubmissionInterceptor = {
 id: "drawing", priority: 2,
 hasPendingInput(target) { return target.type === "answer"; },
 async intercept(input, context) {
   context.onAccepted(async () => {});
   void [context.messages, context.signal, context.surfaceTarget, context.channels];
   // @ts-expect-error Input is readonly.
   input.type = input.type;
   if (input.type === "answer") {
     // @ts-expect-error Nested learner selections are readonly.
     input.answer.values?.push("a");
     // @ts-expect-error Nested native image blocks are readonly.
     input.answer.images[0]!.data = "changed";
     // @ts-expect-error No derived grading authority on hook input.
     input.answer.correct = true;
   }
   if (input.type === "plugin-question-answer" && input.answer && typeof input.answer === "object") {
     // @ts-expect-error JSON answer is recursively readonly, including arrays.
     input.answer.extra = true;
   }
   if (context.type === "answer") {
     const occurrence: PluginSubmissionOccurrence = context.question.occurrence;
     // @ts-expect-error Presentation is recursively readonly.
     context.question.options[0]!.label = "changed";
     // @ts-expect-error Presentation has no answer key.
     void context.question.correctIndices;
     void occurrence;
   }
   const message = context.messages[0];
   if (message?.role === "user" && Array.isArray(message.content)) {
     // @ts-expect-error History is recursively readonly.
     message.timestamp = 2;
   }
   return input;
 }
};
frontend.registerSubmissionInterceptor(hook)();
frontend.refreshSubmissions();
const props: PluginSurfaceProps = { title: "Drawing", content: document.createElement("div"), onClose: async () => {} };
const surface = frontend.ui.openSurface(target.surfaceTarget, { ...props, background: "dimmed" }, { signal: context.signal });
surface.update({ title: "Updated", background: "opaque" });
surface.update({ background: undefined });
// @ts-expect-error Only the approved surface background presets are public.
surface.update({ background: "transparent" });
// @ts-expect-error Surface background is not a general CSS style object.
frontend.ui.openSurface(target.surfaceTarget, { ...props, background: { opacity: 0.8 } }, { signal: context.signal });
// @ts-expect-error The accessible title remains required even without a host heading.
frontend.ui.openSurface(target.surfaceTarget, { content: document.createElement("div") }, { signal: context.signal });
// @ts-expect-error Surface targets cannot be manufactured from session IDs.
const forged: PluginSurfaceTarget = { sessionId: "s" };
// @ts-expect-error Surface API does not take an arbitrary DOM parent.
frontend.ui.openSurface(document.body, props, { signal: context.signal });
// @ts-expect-error Backend hooks are intentionally absent.
backend.registerSubmissionInterceptor(hook);
// @ts-expect-error No generic send capability.
frontend.send(input);
// @ts-expect-error Readiness is synchronous.
const asynchronous: PluginSubmissionInterceptor = { ...hook, hasPendingInput: async () => true };
// @ts-expect-error Registration ID is required.
frontend.registerSubmissionInterceptor({ intercept() {} });
declare const action: PluginActionContext;
if (action.placement === "top-bar" && action.surface === "session") frontend.ui.openSurface(action.surfaceTarget, props, { signal: context.signal });
const images: PluginSubmissionImages = { answer: [{type:"image", data:"aGVsbG8=", mimeType:"image/png"}] };
// @ts-expect-error Transport images are readonly too.
images.answer?.push({type:"image",data:"aA==",mimeType:"image/png"});
void [forged, asynchronous];
`,
	},
	{
		file: "view.mts",
		name: "portable SDK exposes whole-view context and deeply readonly drafts without submission capabilities",
		assertOutput(output) {
			assert.equal(fs.existsSync(path.join(output, "src/server")), false);
		},
		source: `
import type { PluginFrontendContext, PluginSessionViewContext, PluginSessionViewInput, PluginNativeQuestionViewDraft, PluginSurfaceTarget } from "./api/index.d.ts";
declare const frontend: PluginFrontendContext;
frontend.registerAction({ id:"read-view",name:"Read view",run(context){
  if(context.surface!=="session") {
    // @ts-expect-error Non-session placements have no host session content.
    context.view;
    return;
  }
  const view:PluginSessionViewContext=context.view;
  const title:string=view.title;
  const count:number=view.messages.length;
  const rendered:number=view.transcript.length;
  // @ts-expect-error A view snapshot never acknowledges a submission.
  view.onAccepted(()=>{});
  // @ts-expect-error The host owns snapshot identity.
  context.view=view;
  // @ts-expect-error History is immutable.
  view.messages.push(view.messages[0]);
  // @ts-expect-error Projected transcript parts are immutable too.
  view.transcript[0].parts[0].type="changed";
  // @ts-expect-error The composer draft is a detached readonly value.
  view.composer.text="replace learner input";
  const input:PluginSessionViewInput=view.input;
  if(input.type==="answer") {
    const draft:PluginNativeQuestionViewDraft=input.draft;
    const option:string=input.question.options[0].value;
    const target:PluginSurfaceTarget=input.surfaceTarget;
    // @ts-expect-error Actual displayed options are immutable.
    input.question.options.reverse();
    // @ts-expect-error Selected values cannot be modified through view access.
    draft.values.push(option);
    // @ts-expect-error Learner-facing question projection has no answer keys.
    input.question.correctIndices;
    void target;
  }
  if(input.type==="plugin-question-answer") {
    const question:string=input.input.question;
    if(input.draft.answer.status!=="empty") {
      // @ts-expect-error Editor values are readonly snapshot data, not a setter.
      input.draft.answer.value={newValue:true};
    }
    void question;
  }
  if(input.type==="plugin-problem-submission") {
    const statement:string=input.input.statement;
    // @ts-expect-error A custom saved input is immutable.
    input.input.target?.push("another proposition");
    void statement;
  }
  void [title,count,rendered];
}});
`,
	},
];

interface ParsedDiagnostics {
	readonly byFile: Map<string, string[]>;
	readonly unattributed: string[];
	readonly totalAttributed: number;
}

function parseTscDiagnostics(output: string, files: readonly string[]): ParsedDiagnostics {
	const byFile = new Map<string, string[]>(files.map((file) => [file, []]));
	const unattributed: string[] = [];
	const blocks: string[] = [];
	for (const line of output.split(/\r?\n/)) {
		if (!line) continue;
		if (/^\s/.test(line) && blocks.length > 0) {
			blocks[blocks.length - 1] += `\n${line}`;
		} else {
			blocks.push(line);
		}
	}
	let totalAttributed = 0;
	for (const block of blocks) {
		const matchedFile = files.find((file) => block.startsWith(`${file}(`));
		if (matchedFile) {
			byFile.get(matchedFile)!.push(block);
			totalAttributed += 1;
		} else {
			unattributed.push(block);
		}
	}
	return { byFile, unattributed, totalAttributed };
}

const root = path.resolve(import.meta.dirname, "..");
let home = "";
let output = "";
let buildStatus: number | null = null;
let buildOutput = "";
let tscStatus: number | null = null;
let tscOutput = "";
let diagnostics: ParsedDiagnostics = {
	byFile: new Map(),
	unattributed: [],
	totalAttributed: 0,
};

before(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-types-test-"));
	output = path.join(home, "api");
	const build = spawnSync(
		process.execPath,
		[path.join(root, "scripts", "build-plugin-types.mjs"), output],
		{ cwd: root, encoding: "utf8", timeout: 120_000 },
	);
	buildStatus = build.status;
	buildOutput = `${build.stdout ?? ""}${build.stderr ?? ""}`;
	if (buildStatus !== 0) return;

	// An author supplies the declared peer dependencies. This symlink is
	// test-local, not a generated SDK reference to the source checkout.
	fs.symlinkSync(path.join(root, "node_modules"), path.join(home, "node_modules"), "dir");
	for (const fixture of FIXTURES) {
		fs.writeFileSync(path.join(home, fixture.file), fixture.source);
	}
	const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
	const optionGroups = [
		{
			files: FIXTURES.filter((fixture) => fixture.file === "core.mts" || fixture.file === "question.mts" || fixture.file === "submission.mts"),
			args: ["--noEmit", "--strict", "--skipLibCheck", "--allowImportingTsExtensions", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "bundler"],
		},
		{
			files: FIXTURES.filter((fixture) => fixture.file !== "core.mts" && fixture.file !== "question.mts" && fixture.file !== "submission.mts"),
			args: ["--noEmit", "--strict", "--skipLibCheck", "false", "--allowImportingTsExtensions", "--target", "ES2022", "--lib", "ES2023,DOM,DOM.Iterable", "--module", "ESNext", "--moduleResolution", "bundler"],
		},
	];
	let statuses: number[] = [];
	let outputs: string[] = [];
	let allFiles: string[] = [];
	let combinedOutput = "";
	for (const group of optionGroups) {
		const files = group.files.map((fixture) => fixture.file);
		allFiles.push(...files);
		const check = spawnSync(process.execPath, [tsc, ...group.args, ...files], { cwd: home, encoding: "utf8", timeout: 120_000 });
		statuses.push(check.status ?? -1);
		outputs.push(`${check.stdout ?? ""}${check.stderr ?? ""}`);
		combinedOutput += outputs.at(-1);
	}
	tscStatus = statuses.every((status) => status === 0) ? 0 : 1;
	tscOutput = combinedOutput;
	diagnostics = parseTscDiagnostics(tscOutput, allFiles);
});

after(() => {
	if (home) {
		fs.rmSync(home, { recursive: true, force: true });
	}
});

for (const fixture of FIXTURES) {
	test(fixture.name, () => {
		assert.equal(buildStatus, 0, buildOutput);
		fixture.assertOutput?.(output);
		const fileDiagnostics = diagnostics.byFile.get(fixture.file) ?? [];
		assert.equal(fileDiagnostics.length, 0, fileDiagnostics.join("\n"));
		assert.equal(diagnostics.unattributed.length, 0, diagnostics.unattributed.join("\n"));
		if (diagnostics.totalAttributed === 0) {
			assert.equal(tscStatus, 0, tscOutput);
		}
	});
}
