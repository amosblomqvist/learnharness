/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
export * from "./chat-cuts.ts";
export { projectNativePoseMessages } from "./antigravity-pose.ts";
export * from "./graph.ts";
export * from "./source-organization.ts";
export * from "./references.ts";
export { stageSessionDocuments, startDocumentExtraction, type StagedDocument } from "./session-documents.ts";
export { readBoundedFormData as readBoundedForm, FormBodyLimitError } from "../../lib/bounded-form-data.ts";
export * from "./chat-organization.ts";
export * from "./directory.ts";
export * from "./workspaces.ts";
export * from "./plugin-pages.ts";
export * from "./source-deletion.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export { convertPdf } from "../agent/subagents/pdf-ops.ts";
export { joinPages } from "../agent/subagents/pdf-markdown.ts";
export * from "./commit-positions.ts";
export * from "./jobs.ts";
export { prepareSubmissionImages, prepareSubmissionImageChannels } from "./submission-images.ts";
export * from "./stores.ts";
export { refreshWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	readSettingsSnapshot,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";
export {
	promptOverrides,
	readPersonalInstructionsFile,
	writePersonalInstructionsFile,
} from "../store/prompt-overrides.ts";
export { themeStore } from "../store/themes.ts";
export { patchTheme, removeTheme } from "./theme-edit.ts";
export { teachingStyleStore } from "../store/teaching-styles.ts";
export {
	deleteBuiltinStyle,
	getBuiltinStyleDetail,
	listEffectiveBuiltinStyles,
	rememberLastTeachingStyle,
	teachingStyleBodyForRecord,
	teachingStyleRefFor,
	updateBuiltinStyle,
} from "./teaching-styles.ts";
export { isBuiltinStyleId, listBuiltinStyles, readBuiltinStyleSource } from "../agent/teaching-styles.ts";
export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";
export { isValidSegmentPath } from "../core/prompt-segments.ts";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export { authStore, AuthStorageError } from "../store/auth.ts";
export * from "./settings-body.ts";
export { batchTranscriptionPost } from "./batch-stt.ts";
export { customSttKeyGet, customSttKeyMutation, clearCustomSttKey } from "./custom-stt-key.ts";
export { localSttStatusResponse, localSttDownloadResponse, localSttRemoveResponse, transcribeParakeet } from "./local-stt/http.ts";
export { fileAccessConfigurationError } from "./file-access.ts";
export { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";
export { recordStudy, studyHistory } from "./study.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { sideChats, createSideChatService, type SideChatService, type SideChatDeps, type SideStreamEvent } from "./side-chat.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export { abortPluginWorkerActivity } from "./plugin-worker-activity.ts";
export * from "./model-catalog.ts";
export { refreshModelCatalog } from "./remote-model-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse, subscriptionRequestOrigin } from "./web-subscription-http.ts";
export { sessionCost } from "./pricing.ts";
export { initializePlugins, getPluginHost, getPluginAgentContributions, getPluginQuestionTypeResolver, pluginTransport, communityPluginCatalog } from "./plugins.ts";
export {
	PluginStoreError,
	isPluginStoreError,
	getStoreCatalog,
	getStorePluginReadme,
	installStorePlugin,
	uninstallStorePlugin,
	pluginStoreErrorStatus,
	type StoreCatalogPlugin,
	type StoreCatalogRepository,
	type StoreCatalogResult,
	type StoreInstallResult,
} from "./plugin-store.ts";
export { createPluginDocumentRoute } from "./plugin-transport.ts";
export { pluginProblemAvailabilityOf, type ProblemTypeResolver } from "./plugin-problems.ts";
export { pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, preparePluginQuestionDismissal, type QuestionTypeResolver } from "./plugin-questions.ts";
export { claudeCodeInstallationResponse } from "./claude-code.ts";
export { antigravityInstallationResponse } from "./antigravity.ts";
// The custom endpoint module (registers into piModels() + probes for models).
// No import side effects; the boot sync lives in stores.ts.
export * from "./custom-provider.ts";
export { customProviderGet, customProviderMutation } from "./custom-provider-http.ts";
export { codexBinary } from "./codex-binary.ts";
export { checkAntigravityAvailable, checkCodexAvailable } from "./antigravity-dictation.ts";
export * from "./topics.ts";
export { assertNotRestoring, hasActiveWork } from "./sync/active-work.ts";
export { getSyncEngine, recoverPendingSyncRestore, SyncEngine } from "./sync/engine.ts";
export {
	deleteSyncCredentials,
	getSyncCredentialMetadata,
	getSyncProvider,
	listSyncProviderDescriptors,
} from "./sync/provider.ts";
