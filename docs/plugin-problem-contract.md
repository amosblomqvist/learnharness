# Plugin-defined practice problems — host API v1

Custom **practice problem types** share the native practice lifecycle: one active
problem, multiple attempts, and a conclusion or dismissal. An additive problem uses
native `conclude`. An opted-in practice kind can pair its own selected pose and
conclusion tools without creating a separate workflow.
This describes the matching source/build. Match the target app using the downloaded skill's
`bundle.json`; API v1 alone does not identify every available capability. Public types live in
`src/core/plugin-problems.ts` and the type-only `learnharness-plugin-api` SDK.

## Shared lifecycle

- A backend registers one posing tool per problem type. It is contributed to **practice
  agents only**, subject to the existing package-atomic tool-name collision admission.
- Native and plugin poses share the same synchronous one-active-problem gate.
  Native practice keeps graph target validation. A bound practice kind validates
  against its own record's optional `practiceTargets` resolver, or against the
  native graph only if it explicitly binds `record: "graph"`. Failed/dangling
  poses do not activate a problem. An acknowledged
  pose ends the turn, including mixed tool batches, and owes no automatic continuation.
  For additive problems, before acknowledgment the generic collapsible tool trace is unchanged:
  its expandable arguments may include the committed solution, like inspectable agent
  thinking. Accepted poses use the statement-only problem card.
- An additive pose has `statement`, `mode: "recall" | "discrimination" | "composition"`, optional
  `target: string[]`, required `modelSolution: string`, and plugin-defined `payload`.
  Common fields come from the native practice schema; the bound record describes
  the optional target field or omits it when unavailable.
- For additive problems, the host persists the accepted plugin contract in the actual pose acknowledgment's
  `details.pluginProblem`. The saved contract, not a live registry lookup or a guessed
  tool name, identifies historical/active plugin problems. No second question ledger is
  needed: unlike teaching-question placeholders, practice acknowledgments already persist.
  A plugin-record pose keeps the original target values and order in its snapshot;
  resolved ids live only in its exact saved `lhPracticeTarget` annotation. An explicit
  Graph binding instead keeps the ordinary native Graph validation and snapshot input,
  including its usual name normalization. Raw model arguments are unchanged either
  way. Historical display and extraction never re-resolve targets, and a stamp is not
  replay authority.
- One problem accepts multiple learner submissions. Only the existing **`conclude`** tool
  closes native and additive plugin problems. The native conclusion card reveals their
  original committed `modelSolution`.
- Disabling/removing a problem plugin, missing a renderer, or declaring an incompatible
  contract does **not** replace the problem with a native text editor or lose its committed
  solution. Submission is unavailable until compatible implementations return. Dismissal
  remains silent and available while the session's own kind is available. If that kind
  is unavailable, the session is read-only until a matching kind returns.

## Selected problem and conclusion pairs

Declare `practiceLifecycle: { problems: [{ problemTypeId, concludeTypeId }] }` on a
practice kind. Both IDs are local to the kind's plugin. Register the problem with
`registerProblemType` and `availability: "selected"`, and register the closer separately
with `registerConcludeType({ id, label, contractVersion, tool, conclusionSchema })`.
Several problem types can share one closer. Additive problem types are not offered in
these sessions. The native `problem` and `conclude` tools still follow the kind's
settings: `conclude` is offered exactly when `problem` is offered. Neither can replace
a missing selected pair during creation.

The selected pose's envelope is `{ statement, payload, target? }`. Its public
`statement` must be nonblank. `target` is available only when the bound record can
resolve it. There are no `mode` or `modelSolution` fields. The conclusion's envelope is
`{ statement, payload }`; `conclusionSchema` describes the payload. The host owns the
tool execution and validates it against the **saved** pairing. The conclusion does not
stop the turn. No ordinary same-name tool or native conclusion can release a selected
pose. Changes to live registration cannot reinterpret a saved pose or conclusion.
A saved problem can still be concluded while its session kind is active, the kind
still lists the pair, and a closer matching the saved contract is registered.
Removing only the problem type blocks new poses and submissions for that type;
it does not block the saved conclusion. Dismissal ends the exact active problem
silently, without invoking the closer.

Register a selected problem's editor with `registerProblemRenderer` and
`availability: "selected"`. Use `registerConcludeRenderer` for the closer's local type
and supported versions. Its optional `formatConclusionBadge` receives only a detached,
read-only copy of the accepted conclusion input (`{ statement, payload }`) and returns
`PluginBadgeProps`. Its optional `mountConcluded` receives a detached, read-only copy of
the exact accepted pose and conclusion, and an abort signal. Both
run only for an acknowledged conclusion of that owner, type and version. Without a
compatible renderer, the host shows the public statement and no assessment badge.
Failed or unacknowledged lifecycle calls do not expose raw arguments. Exports and
side questions use the public statements; they do not call renderers or disclose
private pose or conclusion payloads. The host never displays or exports a selected
problem's processing result or error; the plugin's own submitted renderer and badge
formatter can still receive it. Trusted plugin code reading `ctx.view.input` and
`ctx.view.messages` can see private data, including the pose payload before conclusion.
`ctx.view.transcript` does not expose that private data. Do not show the learner a
private payload before the problem is concluded.

When the problem owner's record extracts a batch containing an accepted selected
conclusion result, `batch.context.practiceConclusions` identifies the exact problem,
conclusion and admitted attempts in that capture. The relation includes the private
pose and conclusion inputs for extraction. Referenced messages can be context-only;
read their indexed entries without treating them as new batch members. Dismissals,
failed closes and merely proposed closes produce no conclusion relation.

`batch.context.practiceProblems` gives that record every accepted selected problem in the
capture, with its admitted attempts and its conclusion or dismissal. A problem that is still
open has no `end`. A selected pose, attempt, close or dismissal that is not listed does
not count in this capture.

## Backend registration

```ts
import { Type } from "typebox";
import type { PluginBackendContext } from "learnharness-plugin-api";

export function activate(ctx: PluginBackendContext) {
  return ctx.registerProblemType({
    id: "example",
    label: "Example problem",
    contractVersion: 1,
    tool: {
      toolName: "example_problem",
      description: "Pose a practice problem using the example editor.",
    },
    problemSchema: Type.Object({ starter: Type.String() }),
    submissionSchema: Type.String(),
    validateProblem(context) { return undefined; },
    validateSubmission(context) { return undefined; },
    async processSubmission(context) {
      context.signal.throwIfAborted();
      // Run plugin-owned checks against context.submission and the saved input.
      // Return observations, not the host-owned outcome envelope or a verdict.
      return { observedLength: context.submission.length };
    },
  });
}
```

`registerProblemType<Q extends TSchema, S extends TSchema>(definition)` returns an
unregister function. The definition contains:

- Required stable local `id`, `label`, positive safe integer `contractVersion`, `tool`
  (`toolName`, `description`), `problemSchema`, and `submissionSchema`.
- Optional `incompatibleContractVersions: number[]`; an incompatible saved problem stays
  active but unavailable. A differing version not listed is also unavailable.
- Optional synchronous, side-effect-free `validateProblem` and `validateSubmission`,
  returning `undefined`, `[]`, or readable error strings. Async/thenable validation cannot
  grant acceptance. Schemas follow the same bounded finite-JSON/local-reference policy
  as plugin questions. Neither validation nor schema admission coerces/trims the value.
- Optional `processSubmission`, synchronous or awaited, returning **finite JSON**.

Problem validation gets readonly `chatId`, `contractVersion`, and accepted common
`input` including schema-inferred `input.payload`. Submission validation additionally
gets `problemId` and schema-inferred `submission`. Processing adds `thinking: string`,
optional `images: PluginProblemSubmissionImages`, and host-owned `signal: AbortSignal`.
Owned JSON is detached/frozen; the live signal itself is not frozen. No private turn
controller, history accessor, scoring API, or conclude capability is supplied.

### Validate → process → save → continue

The saved schema and pose-frozen refinement/processing requirements govern **each**
submission. Required implementations must be available at the saved contract version.
New hooks do not retroactively change a previously posed problem's requirements.

The host validates synchronously, captures the exact implementation, awaits optional
processing, rechecks canonical problem identity/activation, saves one learner marker,
and starts one normal practice continuation. The marker stores separate `submission`,
`thinking`, optional `images`, and optional `processing`:

```ts
type PluginProblemProcessingOutcome =
  | { result: JsonValue }
  | { error: string };
```

`false`, `null`, zero, and empty JSON/string results are valid observations. Ordinary
throws, rejection, or non-JSON returns become `processing.error` on an **accepted**
submission. They are not a wrong-answer flag or a reason to auto-conclude. The model
reads the saved observations alongside the submission and thinking. Stored observations
are never recomputed on history projection, remount, continuation, or model retry.

Processing uses the existing inline turn-preparation owner, not a background job/queue
or another model request. It is attachable and excludes competing turns/submissions.
HTTP disconnect/navigation does not cancel accepted work. Stop, plugin disable, or exact
registration removal aborts its signal and prevents a late save. Ownership remains held
until the underlying callback actually settles: plugins must cooperate with cancellation
and own any execution timeout. Model/provider choice is captured for the admitted
submission; later picker changes apply to the next request. Plugin-problem POSTs do
**not** automatically repost after a 409. Explicit retry after a pre-save failure may
rerun processing; there is no across-crash exactly-once guarantee.

## Frontend registration and native dock

`ctx.registerProblemRenderer(renderer)` is owner-scoped by plugin ID and stable type ID,
with explicit `supportedContractVersions`. It returns an unregister function.

```ts
import type { PluginProblemRenderer } from "learnharness-plugin-api";

const renderer: PluginProblemRenderer<{ starter: string }, string> = {
  id: "example",
  supportedContractVersions: [1],
  mountSubmissionEditor(container, context) {
    const input = document.createElement("textarea");
    input.value = context.submission.status === "empty"
      ? context.input.payload.starter : String(context.submission.value);
    container.append(input);
    const publish = () => context.onChange({ status: "ready", value: input.value });
    input.addEventListener("input", publish);
    publish();
    return {
      update(props) {
        input.readOnly = !props.active;
        if (props.submission.status !== "empty") input.value = String(props.submission.value);
      },
      focus() { input.focus(); },
      dispose() { input.removeEventListener("input", publish); },
    };
  },
  mountSubmitted(container, context) {
    container.textContent = context.submission;
    // Optional context.processing is observational data; display it as desired.
    // context.headerContainer ?? container can host a generic ctx.ui.mountBadge.
  },
};
// During frontend activation: ctx.registerProblemRenderer(renderer).
```

Both mounts receive the saved `input`, `chatId`, `problemId`, `contractVersion`, and
an `AbortSignal`. `mountSubmissionEditor` also receives `active`, controlled `submission`,
and `onChange`. State is `{status:"empty"}` or `{status:"unready"|"ready",value:JsonValue}`.
A ready editor value is mandatory even when an interceptor has pending external input.
The required handle has `update`, `focus`, `dispose`; optional `handleKeyDown` and
`appendTranscript` use the same editor-handle vocabulary as teaching questions.
The optional `getPreferredContentWidth()` follows the [same width contract](plugin-question-contract.md#7-frontend-slots-drafts-and-lifetime):
base a positive finite CSS-pixel preference on posed content, not the submission draft.
Only an expanded, adopted editor with **Adapt question layout** enabled may widen
beyond the standard dock, under the host's transcript and main-column limits.

The native practice dock retains its statement, then inserts the plugin editor above
**Your thinking**, with one **Submit** button. After acceptance the editor value stays
for further revisions; only thinking unchanged since capture is cleared. The editor
and draft survive collapse and a busy processing/continuation cycle. Stale async mounts,
callbacks, registration replacements, and cleanup cannot mutate a successor generation.

Keyboard behavior shares the existing plugin-editor ownership/IME/layer guards: handled
keys stay with the editor; unhandled Enter submits, Shift+Enter is native editing,
Tab cycles host fields, and unhandled Escape moves directly from editor to thinking.
The reserved Ctrl/Cmd+Enter chord submits a ready answer from anywhere inside the expanded
problem card, including the editor; elsewhere it belongs to whatever has focus. Escape outside the editor retains native
practice discard-confirmation precedence. The host still owns thinking dictation.
Use the [controlled `ctx.ui` widgets](plugin-authoring.md#controlled-host-ui) with the
editor mount signal and `active` state. Option lists, confidence and controls provide
presentation only: the editor still owns draft publication and the host still owns
submission. Delegate `focus()` to a widget's focus handle rather than searching private
host DOM; local arrows/Space do not replace the existing editor key contract.

`mountSubmitted` is optional and receives the exact accepted `submission` plus optional
`processing`; thinking/images stay host-owned presentation channels. Its optional readonly
`headerContainer` is a generation-owned inline suffix after the host label, sharing its
signal and cleanup lifetime. Optional readonly `footerContainer?: HTMLElement` is a
generation-owned block at the bottom of the submission card, after host submission images
and thinking. It shares that same signal/cleanup lifetime. Use it for output that belongs
below thinking; it is not available to `mountSubmissionEditor`. Never replace the host
heading or thinking, move surrounding DOM, or retain either slot across mount generations.
If a rich content slot is absent, use the body for that content. Sync/async mount failure,
replacement, StrictMode replay and unmount remove all generation-owned slots.
Failure/missing renderers use readable saved-value/observation fallback; they do
not erase history or invent success/correctness badges.

`formatProcessingBadge(processing)` is the optional synchronous counterpart to
[`formatGradingBadge`](plugin-question-contract.md#7-frontend-slots-drafts-and-lifetime).
The host passes a detached, deeply frozen copy of the exact readable saved observations
for the renderer's plugin/type/version, before `mountSubmitted` if supplied. A badge can
also accompany the default saved body. Return `PluginBadgeProps`
(`{ text, color? }`, with `var(--lh-success)`, `var(--lh-warning)`, or `var(--lh-error)` as
recommended tones) to put one host-rendered badge after the heading. The host then omits only
`headerContainer`; processing and rich body/footer presentation are unchanged. Don't paint
a duplicate badge. No formatter, `undefined`, or a reported formatter error keeps the
legacy slot. Older hosts ignore the formatter. This only formats recorded observations: it
never changes storage, exports, the model's final assessment, or the native practice path.

## Images and submission interceptors

Plugin practice submissions participate in the existing preparation pipeline:

```ts
// Extract<PluginSubmission, { type: "plugin-problem-submission" }>
{
  type: "plugin-problem-submission",
  submission: /* finite JSON */ "editor value",
  submissionImages: [],
  thinking: { text: "learner reasoning", images: [] },
}
```

The corresponding target has `channels: ["submission", "thinking"]` and
`problem: { problemId, occurrence, pluginId, typeId, contractVersion, label, statement }`.
Identity remains host-owned. Interceptors can transform the value/thinking or attach
images, not retarget the problem. `onAccepted` fires only after canonical acceptance,
so a drawing plugin can retain unsent strokes through cancellation/refusal and clear
only accepted material. Interceptor cancellation and invalid output preserve drafts.

Transport/saved image channels are `images: { submission?, thinking? }`; reading-thinking
is not applicable. Images go through existing structural, byte/MIME, model-capability,
and resize admission. Actual native image blocks reach the model alongside labeled text;
base64 is not stuffed into the structured submission or model-facing JSON string.

## Testing

Cover saved contracts, the shared native/plugin lifecycle/gate/conclusion, registration
revocation, processing ownership/cancellation/repeat submissions, images/interceptors,
controlled dock cleanup/drafts, renderer slots and portable SDK inference. Exercise the
plugin in an isolated app profile as well as component fixtures. Native text-practice
behavior remains independent.
