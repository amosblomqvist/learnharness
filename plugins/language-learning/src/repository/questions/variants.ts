/** A lesson question type is one of two registrations: the check, whose card arrives closed behind the host's button,
 * and the prediction, asked before the teaching, whose card shows open. The host takes this from the registration, not
 * from the model's arguments, so each type that can predict is registered twice. */
import type { PluginQuestionTypeDefinition } from "learnharness-plugin-api";

const PREDICT_SUFFIX = "-predict";
export const predictTypeId = (typeId: string) => `${typeId}${PREDICT_SUFFIX}`;

/** The type a saved question's type id stands for: a prediction reads like its check. */
export function baseTypeId(typeId: unknown): unknown {
  return typeof typeId === "string" && typeId.endsWith(PREDICT_SUFFIX) ? typeId.slice(0, -PREDICT_SUFFIX.length) : typeId;
}

export const isPredictTypeId = (typeId: unknown) => typeof typeId === "string" && typeId.endsWith(PREDICT_SUFFIX);

/** The check and the prediction registrations of one definition. The prediction has no probe tool: probe questions
 * always show open. */
export function checkAndPredict<T extends Pick<PluginQuestionTypeDefinition, "id" | "label" | "teach">>(definition: T,
  predict: { toolName: string; label?: string; resultDescription?: string }): [T, T] {
  const { probe: _probe, ...shared } = definition as T & { probe?: unknown };
  const check = { ...definition, availability: "selected", teachPresentation: "reveal" } as T;
  const prediction = { ...shared, id: predictTypeId(definition.id), label: predict.label ?? definition.label,
    availability: "selected", teachPresentation: "open",
    teach: { toolName: predict.toolName, description: `The predict form of ${definition.teach!.toolName}: the same arguments and rules, asked before you show something. Its card shows open.${predict.resultDescription ? ` ${predict.resultDescription}` : ""}` } } as unknown as T;
  return [check, prediction];
}
