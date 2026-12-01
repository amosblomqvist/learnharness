import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { requirePlanBeforeTeaching } from "../src/agent/teacher-agent.ts";
import { sendToUserTool } from "../src/agent/tools/send-to-user.ts";
import { askUserQuestionTool } from "../src/agent/tools.ts";

const REFUSAL = "Create the lesson plan with plan_init before teaching.";

describe("requirePlanBeforeTeaching", () => {
	it("refuses teaching tools until a plan exists, then lets them through", async () => {
		let planned = false;
		const [send, ask] = requirePlanBeforeTeaching([sendToUserTool, askUserQuestionTool], () => planned);
		const call = () => send!.execute("tc", { message: "hi" } as never) as Promise<{ isError?: boolean; content: { text: string }[] }>;

		const refused = await call();
		assert.equal(refused.isError, true);
		assert.equal(refused.content[0]!.text, REFUSAL);
		assert.equal(ask, askUserQuestionTool); // non-teaching tools untouched

		planned = true;
		assert.notEqual((await call()).isError, true);
	});
});
