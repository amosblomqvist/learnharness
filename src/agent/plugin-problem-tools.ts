import type { AgentTool } from "@earendil-works/pi-agent-core";
import { randomUUID } from "node:crypto";
import { bindingForPluginConclude, createPluginConcludeParameters, createPluginProblemParameters, validatePluginConcludeInput, validatePluginProblemInput, readPluginProblemSnapshot, preparePluginProblemType,
  type PluginConcludeTypeDefinition, type PluginProblemInput, type PluginSelectedProblemInput, type PluginSelectedProblemSnapshot, type PluginProblemSnapshot } from "../core/plugin-problems.ts";
import { freezePluginQuestionValue } from "../core/plugin-questions.ts";
import { resolveTargetId } from "../core/chains.ts";
import { activePracticeProblemError, admitPracticeProblem, type PracticeGate, type PracticeToolContext } from "./tools/practice.ts";
import { practiceTargetParameters } from "../core/practice-problems.ts";
import { omitEmptyPracticeTarget, type PracticeTargetLedger } from "./practice-targets.ts";
import { healEncodedArguments } from "./tools/heal.ts";
import { concludeResult, invalidInputResult, problemResult } from "./tool-execute.ts";
import type { SelectedPracticeLedger } from "./selected-practice.ts";

export type HostProblemRegistration = Parameters<typeof preparePluginProblemType>[0];
export interface NativePluginConcludeContribution {
  pluginId: string;
  definition: PluginConcludeTypeDefinition;
  signal: AbortSignal;
  requireActive(): void;
}
export interface NativePluginProblemContribution {
  pluginId: string;
  definition: HostProblemRegistration;
  conclude?: NativePluginConcludeContribution;
  signal: AbortSignal;
  requireActive(): void;
}
export function pluginProblemTools(contributions: readonly NativePluginProblemContribution[], chatId: string,
  gate: PracticeGate, graphNodes?: PracticeToolContext["graphNodes"], targets?: PracticeTargetLedger, ledger?: SelectedPracticeLedger): AgentTool<any>[] {
  const resolver = targets?.usesGraph ? undefined : targets;
  return contributions.map(contribution => {
    const { definition, pluginId } = contribution;
    const base = createPluginProblemParameters(definition) as ReturnType<typeof createPluginProblemParameters> & { properties: NonNullable<Parameters<typeof healEncodedArguments>[1]["properties"]> };
    const close = contribution.conclude;
    const selected = definition.availability === "selected";
    const permitsTarget = !!(targets?.usesGraph && graphNodes || resolver?.source.capability);
    const parameters = resolver ? practiceTargetParameters(base, resolver.source.capability?.description) : selected && !permitsTarget ? practiceTargetParameters(base, undefined) : base;
    return {
      name: definition.tool.toolName, label: definition.label, description: definition.tool.description,
      parameters, executionMode: "sequential" as const,
      prepareArguments(args: unknown) {
        contribution.requireActive();
        const healed = healEncodedArguments(args, base) as Record<string, unknown>;
        if (resolver) return !selected || permitsTarget ? omitEmptyPracticeTarget(healed) : healed;
        if (!graphNodes || !Array.isArray(healed.target)) return healed;
        const nodes = graphNodes();
        return { ...healed, target: healed.target.map(target => typeof target === "string" ? resolveTargetId(target, nodes) ?? target : target) };
      },
      async execute(toolCallId: string, input: unknown, signal?: AbortSignal) {
        contribution.requireActive();
        if (signal?.aborted || contribution.signal.aborted) throw new Error("Operation aborted");
        const toolName = definition.tool.toolName;
        if ((resolver || selected) && gate.problemActive) return activePracticeProblemError(toolName);
        if (selected && (!ledger || !close || !targets || (!permitsTarget && input && typeof input === "object" && Object.hasOwn(input, "target")))) {
          return invalidInputResult(toolName, ["The selected practice pose or its target is unavailable."]);
        }
        const resolved = resolver?.admit(input as PluginSelectedProblemInput, toolName, signal);
        if (resolved && "problems" in resolved) return invalidInputResult(toolName, resolved.problems);
        const accepted = validatePluginProblemInput(definition, { chatId, input });
        if (!accepted.ok) return invalidInputResult(definition.tool.toolName, accepted.problems);
        const fields = { problemId: randomUUID(), pluginId, typeId: definition.id, label: definition.label,
          contractVersion: definition.contractVersion, input: accepted.value,
          problemSchema: definition.problemSchema, submissionSchema: definition.submissionSchema,
          requiresSubmissionRefinement: !!definition.validateSubmission, requiresProcessing: !!definition.processSubmission };
        contribution.requireActive();
        if (resolved && (contribution.signal.aborted || !resolved.accepted.isCurrent())) return invalidInputResult(toolName, ["The saved practice target source is no longer available."]);
        const admission = admitPracticeProblem(gate, accepted.value, resolver ? undefined : graphNodes, toolName);
        if ("error" in admission) return admission.error;
        const contributionCurrent = () => {
          try { contribution.requireActive(); return !contribution.signal.aborted; }
          catch { return false; }
        };
        let result;
        if (selected) {
          const snapshot: PluginSelectedProblemSnapshot = freezePluginQuestionValue({ protocolVersion: 2, ...fields, conclude: bindingForPluginConclude(close!.definition) });
          const authority = () => {
            try {
              close!.requireActive();
              return !close!.signal.aborted && contributionCurrent() && sourceStillCurrent(targets, !!accepted.value.target?.length);
            } catch { return false; }
          };
          const ack = { ...problemResult(), details: {} };
          if (!ledger!.stage(input as object, toolCallId, toolName, ack, { type: "pose", snapshot }, authority)) {
            gate.problemActive = false;
            return invalidInputResult(toolName, ["Problem call occurrence unavailable."]);
          }
          gate.selected = true;
          result = ack;
        } else {
          const pluginProblem: PluginProblemSnapshot = freezePluginQuestionValue({ protocolVersion: 1, ...fields, input: fields.input as PluginProblemInput });
          result = { ...problemResult(), details: { pluginProblem } };
        }
        if (resolved) resolved.accepted.acknowledge(result, contributionCurrent);
        else targets?.acknowledgeGraph(input as PluginSelectedProblemInput, toolName, result, admission.graphTarget, contributionCurrent);
        return result;
      },
    };
  });
}
function sourceStillCurrent(targets: PracticeTargetLedger | undefined, tagged: boolean): boolean {
  try { const authority = targets?.source.authority(); return authority === "record" || (!tagged && authority === "session"); }
  catch { return false; }
}

export function pluginConcludeTools(contributions: readonly NativePluginConcludeContribution[], gate: PracticeGate, ledger: SelectedPracticeLedger, targets?: PracticeTargetLedger): AgentTool<any>[] {
  return contributions.map(contribution => {
    const { definition, pluginId } = contribution, name = definition.tool.toolName;
    const parameters = createPluginConcludeParameters(definition) as ReturnType<typeof createPluginConcludeParameters> & Parameters<typeof healEncodedArguments>[1];
    return {
      name, label: definition.label, description: definition.tool.description, parameters, executionMode: "sequential" as const,
      prepareArguments(args: unknown) { contribution.requireActive(); return healEncodedArguments(args, parameters); },
      async execute(toolCallId: string, args: unknown, signal?: AbortSignal) {
        contribution.requireActive();
        if (signal?.aborted || contribution.signal.aborted) throw new Error("Operation aborted");
        const pose = gate.selected;
        if (!gate.problemActive || !pose || pose === true || pose.snapshot.pluginId !== pluginId ||
          pose.snapshot.conclude.typeId !== definition.id || pose.snapshot.conclude.contractVersion !== definition.contractVersion || pose.snapshot.conclude.toolName !== name) {
          return invalidInputResult(name, ["There is no saved active problem paired with this conclusion tool."]);
        }
        const input = validatePluginConcludeInput(pose.snapshot.conclude, args);
        if (!input) return invalidInputResult(name, ["Conclusion does not satisfy the saved contract."]);
        const authority = () => {
          try { contribution.requireActive(); return !contribution.signal.aborted && sourceStillCurrent(targets, !!pose.snapshot.input.target?.length); }
          catch { return false; }
        };
        const ack = { ...concludeResult(), details: {} };
        if (!ledger.stage(args as object, toolCallId, name, ack, { type: "close", pose, input }, authority)) return invalidInputResult(name, ["Conclusion occurrence unavailable."]);
        gate.problemActive = false; gate.selected = undefined; gate.lastConcludeCallId = null;
        return ack;
      },
    };
  });
}
/** Practice ACKs persist; a successful host snapshot also stops mixed tool batches. */
export function isPluginProblemPoseAcknowledgment(value: unknown): boolean {
  const result = value as { isError?: boolean; details?: { pluginProblem?: unknown } } | undefined;
  return !!result && !result.isError && !!readPluginProblemSnapshot(result.details?.pluginProblem);
}
