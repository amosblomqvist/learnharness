import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { it } from "node:test";
import React from "react";

import { PATHS } from "../config.ts";
import { chatStore } from "../src/store/chats.ts";

it("loads and lists a chat record that still has visualArtifacts", () => {
	const chat = chatStore.createChat("Legacy visuals");
	const file = path.join(PATHS.chats, `${chat.id}.json`);
	const raw = JSON.parse(fs.readFileSync(file, "utf8"));
	fs.writeFileSync(file, JSON.stringify({ ...raw, visualArtifacts: { old: { id: "old", version: 1 } } }));

	assert.equal(chatStore.getChat(chat.id)?.title, "Legacy visuals");
	const summary = chatStore.listChats().find((c) => c.id === chat.id);
	assert.ok(summary);
	assert.equal("visualArtifacts" in summary, false);
	chatStore.deleteChat(chat.id);
});
