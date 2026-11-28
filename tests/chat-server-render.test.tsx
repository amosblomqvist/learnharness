import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";

for (const pending of [false, true]) test(`Chat server-renders ${pending ? "a pending question" : "an empty session"} without extending React refs`, () => {
  const messages = pending ? [{
    id: "question", role: "assistant" as const, api: "openai-completions" as const, provider: "fixture", model: "fixture", timestamp: 1,
    stopReason: "toolUse" as const, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [{ type: "toolCall" as const, id: "pending", name: "explain", arguments: { question: "Explain the result", correctAnswer: "Fixture" } }],
  }] : [];
  const html = renderToString(
    <AppRouterContext.Provider value={{ bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, async prefetch() {} }}>
      <PathnameContext.Provider value="/chat/one">
        <InteractionLayersProvider>
          <ServerEventsProvider><Chat chatId="one" title="Synthetic lesson" initialMessages={messages} /></ServerEventsProvider>
        </InteractionLayersProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
  assert.match(html, /Synthetic lesson/);
});
