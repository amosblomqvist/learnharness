export type ChatKind = "teach" | "practice";
export interface SessionSummary {
  id: string;
  title: string;
  kind: ChatKind;
  updatedAt: string;
  busy: boolean;
  pendingQuestion?: boolean;
  pendingProblem?: boolean;
  messageCount?: number;
}
export interface Occurrence {
  messageId: string;
  contentIndex: number;
  toolCallId: string;
  toolName: string;
}
export interface PendingQuestion {
  toolCallId: string;
  kind: "quiz" | "ask" | "explain";
  question: string;
  context?: string;
  mode: "single-select" | "multi-select" | "text";
  options: { label: string; value: string; description?: string }[];
  occurrence: Occurrence;
}
export interface PendingProblem {
  toolCallId: string;
  statement: string;
  mode?: string;
  occurrence: Occurrence;
}
export type MessagePart =
  | { type: "text" | "notice"; text: string }
  | {
      type: "question-result";
      question: string;
      answer: string;
      correct?: boolean;
      explanation?: string;
    }
  | { type: "problem"; statement: string }
  | { type: "reveal"; statement: string; solution: string; feedback?: string }
  | { type: "artifact"; title: string };
export interface MobileMessage {
  id: string;
  role: "user" | "assistant";
  parts: MessagePart[];
}
export interface SessionSnapshot {
  id: string;
  title: string;
  kind: ChatKind;
  messages: MobileMessage[];
  pendingQuestion: PendingQuestion | null;
  pendingProblem: PendingProblem | null;
  busy: boolean;
  error: string | null;
  canContinue: boolean;
  canNext: boolean;
  unsupportedInteraction: string | null;
}
export interface AnswerFields {
  values?: string[];
  text?: string;
  other?: string;
  thinking?: string;
  readingThinking?: string;
  dontKnow?: boolean;
  confidence?: number;
}
export type SessionAction =
  | { type: "text"; text: string }
  | ({
      type: "answer";
      toolCallId: string;
      occurrence: Occurrence;
    } & AnswerFields)
  | {
      type: "thinking";
      problemCallId: string;
      text: string;
      occurrence: Occurrence;
    }
  | { type: "dismiss"; toolCallId: string; occurrence: Occurrence }
  | { type: "dismiss-problem"; problemCallId: string; occurrence: Occurrence }
  | { type: "next" | "continue" | "retry" | "stop" };
