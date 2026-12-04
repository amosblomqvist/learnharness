import type {
  MobileMessage,
  PendingQuestion,
  SessionAction,
  SessionSnapshot,
  SessionSummary,
} from "./contracts";

export const EXAMPLE_PREFIX = "example-";
const BASE = "/api/mobile/chats";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const message = (
  id: string,
  role: MobileMessage["role"],
  text: string,
): MobileMessage => ({
  id,
  role,
  parts: [{ type: "text", text }],
});
const occurrence = (id: string, toolName: string) => ({
  messageId: `${id}-prompt`,
  contentIndex: 0,
  toolCallId: `${id}-question`,
  toolName,
});
function session(
  id: string,
  title: string,
  kind: SessionSnapshot["kind"],
  messages: MobileMessage[],
): SessionSnapshot {
  return {
    id: `${EXAMPLE_PREFIX}${id}`,
    title,
    kind,
    messages,
    pendingQuestion: null,
    pendingProblem: null,
    busy: false,
    error: null,
    canContinue: false,
    canNext: false,
    unsupportedInteraction: null,
  };
}
function initialSessions(): SessionSnapshot[] {
  const lesson = session("lesson", "Why the sky turns red", "teach", [
    message(
      "lesson-1",
      "user",
      "Why does sunset look red if the daytime sky is blue?",
    ),
    message(
      "lesson-2",
      "assistant",
      "## The same light, a longer journey\n\nSunlight contains many colors. Air molecules scatter short blue wavelengths more strongly than long red wavelengths.\n\nAt midday, scattered blue light reaches your eyes from across the sky. Near sunset, sunlight travels through much more air before reaching you directly. Much of its blue light has already scattered away, leaving warmer reds and oranges.\n\n**Try the mental picture:** a flashlight through a thin layer of fog versus a very long stretch of it. The path length matters.",
    ),
    message("lesson-3", "user", "So the Sun itself hasn’t changed color?"),
    message(
      "lesson-4",
      "assistant",
      "Exactly. The light source is essentially the same; the atmosphere changes which wavelengths reach you along that path.\n\nTap **Continue** for the next prepared part of this example.",
    ),
  ]);
  lesson.canContinue = true;
  const quiz = session("quiz", "A probability intuition check", "teach", [
    message("quiz-1", "user", "Help me understand independent coin flips."),
    message(
      "quiz-2",
      "assistant",
      "A fair coin has landed heads five times in a row. That feels like a streak — but the coin has no memory.\n\nTry this question. You can choose an answer, add your reasoning, and set your confidence.",
    ),
  ]);
  quiz.pendingQuestion = {
    toolCallId: "quiz-question",
    kind: "quiz",
    question: "What is the chance that the next fair coin flip is tails?",
    mode: "single-select",
    options: [
      { label: "More than 50% — tails is due", value: "due" },
      { label: "Exactly 50%", value: "half" },
      { label: "Less than 50% — heads is on a streak", value: "streak" },
    ],
    occurrence: occurrence("quiz", "quiz"),
  };
  const practice = session(
    "practice",
    "Find the break-even point",
    "practice",
    [
      message(
        "practice-1",
        "user",
        "Give me a practical algebra problem and let me reason it through.",
      ),
      message(
        "practice-2",
        "assistant",
        "Start by separating the fixed cost from the cost of each item. Write down your reasoning; then this example will reveal a prepared worked solution.",
      ),
    ],
  );
  practice.pendingProblem = {
    toolCallId: "practice-question",
    statement:
      "A small print shop pays $60 to set up a run of posters. Each poster costs $3 to print and sells for $8. How many posters must it sell to break even?",
    mode: "deliberate",
    occurrence: occurrence("practice", "problem"),
  };
  const recall = session("recall", "Explain it in your own words", "teach", [
    message(
      "recall-1",
      "user",
      "Teach me the difference between correlation and causation.",
    ),
    message(
      "recall-2",
      "assistant",
      "Ice-cream sales and swimming accidents can rise together. That does not mean ice cream causes accidents. Hot weather can influence both.\n\n**Correlation** means two things vary together. **Causation** means changing one produces a change in the other. A third variable can create a correlation without that direct causal link.",
    ),
  ]);
  recall.pendingQuestion = {
    toolCallId: "recall-question",
    kind: "explain",
    question:
      "A city finds that streets with more firefighters have more fire damage. Why doesn’t this show that firefighters cause the damage?",
    context:
      "Use your own words. This preview shows a prepared comparison, not AI grading.",
    mode: "text",
    options: [],
    occurrence: occurrence("recall", "explain"),
  };
  const interactive = session(
    "interactive",
    "An interactive pendulum lab",
    "teach",
    [
      message(
        "interactive-1",
        "user",
        "Can I play with a pendulum instead of just reading an explanation?",
      ),
      message(
        "interactive-2",
        "assistant",
        "A generated desktop demo can let you change a pendulum’s length and gravity, then watch how its motion changes. You could compare a short pendulum on Earth with the same pendulum on the Moon.\n\nFor small swings, a longer pendulum takes more time to complete a cycle. Stronger gravity makes it swing faster.",
      ),
      {
        id: "interactive-3",
        role: "assistant",
        parts: [
          { type: "artifact", title: "Pendulum lab · interactive demo" },
          {
            type: "notice",
            text: "Illustrative artifact card. Generated interactive demos run on desktop today; this mobile preview does not run the simulation.",
          },
        ],
      },
      message(
        "interactive-4",
        "assistant",
        "The mobile app can show the surrounding lesson and native questions. The generated interactive canvas itself still needs the desktop renderer.",
      ),
    ],
  );
  return [quiz, practice, lesson, recall, interactive];
}

/** A deliberately small scripted lesson collection, with no storage or network access. */
export class ExampleSessions {
  private sessions = initialSessions();
  private turn = 0;
  reset() {
    this.sessions = initialSessions();
    this.turn = 0;
  }
  private append(
    s: SessionSnapshot,
    parts: MobileMessage["parts"],
    role: MobileMessage["role"] = "assistant",
  ) {
    s.messages.push({ id: `${s.id}-turn-${++this.turn}`, role, parts });
  }
  request<T>(method: "GET" | "POST", path: string, body?: unknown): T {
    if (path === BASE) {
      if (method !== "GET")
        throw new Error(
          "Examples are prepared conversations. Choose one from Sessions, or leave demo mode to start your own.",
        );
      const chats: SessionSummary[] = this.sessions.map((s, index) => ({
        id: s.id,
        title: s.title,
        kind: s.kind,
        updatedAt: `2026-12-04T${String(12 - index).padStart(2, "0")}:00:00.000Z`,
        busy: false,
        pendingQuestion: !!s.pendingQuestion,
        pendingProblem: !!s.pendingProblem,
        messageCount: s.messages.length,
      }));
      return clone({ chats }) as T;
    }
    const s = this.sessions.find((item) => path === `${BASE}/${item.id}`);
    if (!s)
      throw new Error(
        "That session is not part of this demo. Return to the example sessions.",
      );
    if (method === "GET") return clone(s) as T;
    const action = body as SessionAction;
    if (!action || typeof action !== "object")
      throw new Error("Choose an example action.");
    if (action.type === "answer") this.answer(s, action);
    else if (action.type === "thinking") {
      const problem = s.pendingProblem;
      if (
        !problem ||
        action.problemCallId !== problem.toolCallId ||
        !sameOccurrence(action.occurrence, problem.occurrence)
      )
        throw new Error(
          "This example problem has already changed. Refresh and try again.",
        );
      if (!action.text.trim()) throw new Error("Add your reasoning first.");
      this.append(s, [{ type: "problem", statement: problem.statement }]);
      this.append(s, [{ type: "text", text: action.text }], "user");
      this.append(s, [
        {
          type: "reveal",
          statement: problem.statement,
          solution:
            "Each poster contributes $8 − $3 = **$5** toward the setup cost.\n\nBreak-even means profit is zero:\n\n**5 × posters = 60**, so **posters = 12**.\n\nAt 12 posters, revenue is $96 and total cost is $60 + $36 = $96.",
          feedback:
            "Prepared example solution — your reasoning has been recorded locally, but it has not been evaluated by a model.",
        },
      ]);
      s.pendingProblem = null;
      s.canNext = true;
    } else if (action.type === "next" && s.canNext) {
      this.append(s, [
        {
          type: "text",
          text: "That completes this prepared practice example. In a live session, your desktop model can choose the next problem based on your work. Reset examples in Settings to try again.",
        },
      ]);
      s.canNext = false;
    } else if (action.type === "continue" && s.canContinue) {
      this.append(s, [
        {
          type: "text",
          text: "## One more connection\n\nThe same scattering idea helps explain why distant mountains can look blue: light scattered by the air between you and the mountain adds a blue haze.\n\nThat completes this prepared lesson. In a live session, you can ask follow-up questions and the desktop model will respond.",
        },
      ]);
      s.canContinue = false;
    } else if (
      action.type === "dismiss" &&
      s.pendingQuestion &&
      action.toolCallId === s.pendingQuestion.toolCallId &&
      sameOccurrence(action.occurrence, s.pendingQuestion.occurrence)
    ) {
      s.pendingQuestion = null;
      this.append(s, [
        {
          type: "notice",
          text: "Example question skipped. Reset examples in Settings to try it again.",
        },
      ]);
    } else if (
      action.type === "dismiss-problem" &&
      s.pendingProblem &&
      action.problemCallId === s.pendingProblem.toolCallId &&
      sameOccurrence(action.occurrence, s.pendingProblem.occurrence)
    ) {
      s.pendingProblem = null;
      this.append(s, [
        {
          type: "notice",
          text: "Example problem skipped. Reset examples in Settings to try it again.",
        },
      ]);
    } else {
      throw new Error(
        "This is a scripted example. Try its question or practice prompt; leave demo mode for an open-ended conversation.",
      );
    }
    return { ok: true } as T;
  }
  private answer(
    s: SessionSnapshot,
    action: Extract<SessionAction, { type: "answer" }>,
  ) {
    const q = s.pendingQuestion;
    if (
      !q ||
      action.toolCallId !== q.toolCallId ||
      !sameOccurrence(action.occurrence, q.occurrence)
    )
      throw new Error(
        "This example question has already changed. Refresh and try again.",
      );
    if (
      !action.dontKnow &&
      (q.mode === "text" ? !action.text?.trim() : !action.values?.length)
    )
      throw new Error("Choose or write an answer first.");
    const answer = action.dontKnow
      ? "I don’t know yet"
      : q.mode === "text"
        ? action.text!.trim()
        : q.options
            .filter((o) => action.values?.includes(o.value))
            .map((o) => o.label)
            .join(", ");
    if (!answer) throw new Error("Choose one of the example answers.");
    if (action.thinking?.trim())
      this.append(s, [{ type: "text", text: action.thinking.trim() }], "user");
    this.append(s, [
      {
        type: "question-result",
        question: q.question,
        answer,
        ...(q.kind === "quiz"
          ? {
              correct:
                !action.dontKnow &&
                action.values?.length === 1 &&
                action.values[0] === "half",
            }
          : {}),
        explanation:
          q.kind === "quiz"
            ? "Each flip is independent. Earlier flips do not change the next outcome, so tails remains **50%**. Thinking that tails is now ‘due’ is the gambler’s fallacy.\n\nThis feedback is scripted locally for the example."
            : "A larger fire tends to cause more damage **and** bring more firefighters. Fire severity is a common cause of both.\n\nThis is a prepared comparison answer, not an assessment of what you wrote.",
      },
    ]);
    s.pendingQuestion = null;
  }
}
function sameOccurrence(
  a: PendingQuestion["occurrence"],
  b: PendingQuestion["occurrence"],
) {
  return (
    !!a &&
    a.messageId === b.messageId &&
    a.contentIndex === b.contentIndex &&
    a.toolCallId === b.toolCallId &&
    a.toolName === b.toolName
  );
}
