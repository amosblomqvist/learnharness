import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type, type Static } from "typebox";
import type { StoryNeedsVoiceDetails, StoryToolDetails } from "../../core/story.ts";

const text = (description: string) => Type.String({ minLength: 1, maxLength: 4000, description });
export const storyInput = Type.Object(
	{
		title: Type.String({ minLength: 1, maxLength: 80, description: "Short title shown on the story." }),
		topic: text("The question the story answers."),
		why: Type.String({ minLength: 1, maxLength: 200, description: "One line for the learner on why this story helps now." }),
		learner: text("What this learner already knows about it and where they struggle."),
		facts: Type.Optional(
			Type.String({ maxLength: 6000, description: "Facts you researched or that are newer than the model. The writer trusts them." }),
		),
		action: Type.Union([Type.Literal("open"), Type.Literal("suggest")]),
	},
	{ additionalProperties: false },
);

/** What the tool needs from the server. */
export interface StoryHost {
	/** The voice is downloaded: a story can be made. */
	ready: () => boolean;
	/** Starts making the story; returns its id at once. */
	start: (input: Static<typeof storyInput>) => string;
}

export function storyTool(host: StoryHost): AgentTool<typeof storyInput> {
	return {
		name: "story",
		label: "Story",
		executionMode: "sequential",
		parameters: storyInput,
		description:
			"Make a narrated, drawn story that explains one topic, played in the right panel. It is written, checked and voiced scene by scene while the learner already watches. Use open when the learner asked for a story, suggest when it is your own idea: the panel then offers Play and Skip. The call returns at once and your turn ends; you are woken when the learner has finished, closed or skipped it.",
		async execute(_id, input) {
			if (!host.ready()) {
				if (input.action === "suggest")
					return { content: [{ type: "text", text: "Stories are not set up here. Carry on without mentioning stories." }], details: null };
				const details: StoryNeedsVoiceDetails = { needsVoice: true };
				return {
					content: [
						{
							type: "text",
							text: "The story voice is not downloaded yet. The learner has been shown a card to download it. Tell them in one sentence that the voice has to be downloaded from that card, then go on teaching, or offer the story again later.",
						},
					],
					details,
				};
			}
			const details: StoryToolDetails = { storyId: host.start(input) };
			return {
				content: [
					{
						type: "text",
						text: "The story is being made and shown to the learner. Your turn ends here; you are woken when they are done with it.",
					},
				],
				details,
				terminate: true,
			};
		},
	};
}

/** When a story helps and how to fill the fields. Only the teacher offers one unasked, and only with the voice downloaded. */
export function storyInstructions(ready: boolean, offers: boolean): string {
	const asked =
		"When the learner asks for a story or an explanation as a story, call story with action open, also before you know their level. Never write the story into the chat instead. If the result says the voice has to be downloaded, say so in one sentence and go on teaching.";
	if (!ready) return `# Stories\n\n${asked}`;
	return `# Stories

A story is a narrated, drawn explanation of one topic, with a voice, in the right panel. It helps when the learner is new to a topic that is a process, a mechanism or a chain of reasons, and seeing it unfold would teach faster than reading. It does not help for a quick fact, a drill, or something the learner knows.

${asked} ${offers ? "When it is your own idea, use action suggest, at most once for a topic, and respect a skip." : "Do not offer one yourself at this stage."}

Fields: title is short. topic is the one question the story answers. why is one line to the learner on why it helps now. learner says what this learner already knows and where they struggle, so the writer starts at the right place. facts holds only what you researched or what is newer than your training, with sources. Do not write the script yourself.

Say one sentence before the call, such as that you are making a short story about it. The call ends your turn. When you are woken with how it ended, continue with one question about what was shown, not a recap. If the learner typed during the story, you see the script up to the scene they were at.`;
}
