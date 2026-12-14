import { Value } from "typebox/value";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { simulationInput, isSimulationInput } from "../../core/simulation.ts";

export const simulationTool: AgentTool<typeof simulationInput> = {
	name: "simulation",
	label: "Interactive simulation",
	executionMode: "sequential",
	parameters: simulationInput,
	description: `Create a working simulation in the exercise panel. Use open when requested, suggest otherwise. For edit copy the latest revision and supply the whole revised model. Keep model.id and control ids stable for compatible edits. Use new ids for different meanings, preserve units. For Test help call hint with revision and summary only before giving a hint. Never edit Test. Use one action per response. Practice requires approval. Don't assume the change was accepted.
Provide a goal with the assumptions and experiment to try. Use short alphanumeric or underscore IDs starting with a letter. Numeric sliders need initial values aligned to min + n * step and unit (empty string if dimensionless). Columns are labels with units. First column is increasing time or x. The app supplies controls, chart, table, replay, history and chat.
code is the BODY of a synchronous JavaScript function with parameter p (object of slider values by id). No DOM, imports, network, timers or APIs. Return {rows,frames}. rows is 2–600 arrays of finite numbers in column order. frames is optional but preferred, one array of drawing marks per row on a 400 by 160 canvas, origin top left. Marks are ["line",x1,y1,x2,y2,color], ["circle",cx,cy,r,color], ["rect",x,y,width,height,color] or ["text",x,y,"label",color]. Color is an integer 0–5, 0 foreground, 1–5 accents. Use at most 100 marks per frame, 2 MB total. Example body for two columns: const rows=[],frames=[]; for(let i=0;i<100;i++){const y=p.amplitude*Math.sin(i/10); rows.push([i,y]); frames.push([["circle",i*4,80-y,5,1]])} return {rows,frames};`,
	async execute(_id, input) {
		if (!isSimulationInput(input)) {
			const issues = Value.Errors(simulationInput, input)
				.slice(0, 4)
				.map((e) => e.instancePath + " " + e.message);
			throw Error(
				issues.join(", ") ||
					"Include model with unique control ids, positive step and aligned initial values. For edit or hint include revision. Omit model for hint.",
			);
		}
		return {
			content: [{ type: "text", text: "Sent to the exercise panel. Wait for the learner’s next snapshot before editing." }],
			details: input,
		};
	},
};
