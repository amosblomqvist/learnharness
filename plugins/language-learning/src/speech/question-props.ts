/** What the cards of the lesson question types receive: the host's selected input, the public question and the
 * plugin's payload, with the teaching node in a lesson. */
import type { PluginQuestionEditorProps, PluginQuestionMountContext, PluginSelectedQuestionInput } from "learnharness-plugin-api";

export type EditorProps<Q> = PluginQuestionEditorProps<Q, PluginSelectedQuestionInput<Q>>;
export type MountContext<Q> = PluginQuestionMountContext<Q, PluginSelectedQuestionInput<Q>>;
