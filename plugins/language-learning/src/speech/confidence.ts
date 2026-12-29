/** The learner's Confidence on a picked answer: part of the plugin's answer, drawn with the app's controls. */
import type { PluginConfidenceValue } from "learnharness-plugin-api";

export const CONFIDENCE_STOPS = [0, 30, 50, 70, 90, 100] as const satisfies readonly PluginConfidenceValue[];
export const DEFAULT_CONFIDENCE: PluginConfidenceValue = 50;
export const confidenceSchema = { enum: CONFIDENCE_STOPS } as const;

export function confidenceStop(value: unknown): PluginConfidenceValue | undefined {
  return CONFIDENCE_STOPS.find(stop => stop === value);
}
