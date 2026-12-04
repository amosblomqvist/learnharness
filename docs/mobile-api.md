# Mobile session API

The companion talks to Electron's authenticated mobile gateway. The gateway
forwards only these endpoints to the existing desktop-owned loopback server;
the phone never receives the desktop HTTP capability, provider keys or OAuth
credentials. The installed desktop remains the sole writer and model runner.

## Routes

- `GET /api/mobile/chats` → `{chats:[{id,title,kind,createdAt,updatedAt,pendingQuestion,pendingProblem,busy}]}`.
- `POST /api/mobile/chats`, body `{title?,kind?:"teach"|"practice"}` → `{id,title}`.
- `GET /api/mobile/chats/:id` → `MobileSession`, defined in
  `src/server/mobile-session-view.ts`.
- `POST /api/mobile/chats/:id`, body one action below → ordinary HTTP status
  with `{ok:true}` or the existing desktop error envelope.

Creation preserves the desktop's per-session strong-model default. No model
configuration, credential administration, generic filesystem access, deletion
or plugin administration is exposed by this API.

## Snapshot

```ts
interface MobileSession {
  id: string; title: string; kind: "teach" | "practice";
  messages: {id: string; role: "user" | "assistant"; parts: MobilePart[]}[];
  pendingQuestion: null | {
    id: string; toolCallId: string; kind: "quiz" | "ask" | "explain";
    question: string; context?: string;
    mode: "single-select" | "multi-select" | "text";
    options: {label: string; value: string; index: number}[];
    questionType?: "predict" | "check";
    occurrence: Occurrence;
  };
  pendingProblem: null | {
    toolCallId: string; statement: string; mode?: string; occurrence: Occurrence;
  };
  unsupportedInteraction: string | null;
  busy: boolean; error: string | null; canContinue: boolean; canNext: boolean;
}
type Occurrence = {messageId:string; contentIndex:number; toolCallId:string; toolName:string};
type MobilePart =
  | {type:"text";text:string}
  | {type:"question-result";question:string;answer:string;correct?:boolean;explanation?:string}
  | {type:"problem";statement:string}
  | {type:"reveal";statement:string;solution:string;feedback?:string}
  | {type:"notice";text:string}
  | {type:"artifact";title:string};
```

This is a projection of the saved native record, using the desktop's
`projectView`. Raw tool inputs/results, reasoning, file paths and provider
metadata are not returned. Quiz keys and explain commitments remain on the
desktop until answered; practice solutions appear only after successful
conclusion. Unimplemented plugin interactions show a specific desktop-needed
notice, rather than accepting a misleading plain-text submission.

## Actions

```ts
{type:"text",text:string}
{type:"answer",toolCallId:string,occurrence:Occurrence,
 values?:string[],text?:string,other?:string,dontKnow?:boolean,
 thinking?:string,readingThinking?:string,confidence?:number}
{type:"thinking",problemCallId:string,text:string,occurrence:Occurrence}
{type:"dismiss",toolCallId:string,occurrence:Occurrence}
{type:"dismiss-problem",problemCallId:string,occurrence:Occurrence}
{type:"next"} | {type:"continue"} | {type:"retry"} | {type:"stop"}
```

Always echo the snapshot's `occurrence` for question/problem actions. Stale
occurrences return 412; preserve the draft and refresh. Options use the exact
returned values, not their labels or display positions. The server performs
the same deterministic option ordering and grading as desktop; supplied
`correct`, answer keys or other extra fields have no authority.

An active native question requires `answer`; an active practice problem
requires `thinking`. A concluded practice problem waits for an explicit
`next`. Dismissal is silent and wakes no agent. `stop` aborts the selected
existing turn; a 409 means no turn remains and the client should refresh.
Model setup/subscription errors preserve the existing desktop status/envelope.

## Refresh behavior

This initial version uses snapshots: poll while visible (about one second
while busy, five seconds idle), refresh on foreground/navigation, suspend in
the background. Replies appear when the server persists a completed turn;
there is no token-by-token mobile stream yet. Polling or leaving the app
never cancels execution. Refresh after each successful action or stale-state
error. Avoid blindly retrying POSTs after network loss: first read the saved
session to determine whether the action was accepted.

Native image attachment/upload, rich plugin editors and interactive desktop
artifacts are not included in this first companion. Their safe fallback is
to continue the relevant item on the computer.

Completed `demo` and `visual` steers project to assistant `artifact` cards with a
display title only. Failed or aborted visual deliveries project to a generic
notice. Their HTML/SVG, result notes, machine-facing steer text and image paths
are excluded. The local example mode uses these same DTOs but never calls this
API or persists example conversations to the paired desktop.
