/**
 * THE CORE PUBLIC API — the only module the shell (app/, components/) may
 * import. Everything exported here is browser-safe: pure logic + types,
 * no node builtins, no fs, no network.
 *
 * Server-side surfaces (chat streaming, store reads) live behind
 * src/server's barrel instead — the import law (eslint.config.mjs):
 *
 *   components/**  →  "@/src/core"        (this barrel, ONLY)
 *   app/**         →  "@/src/core" + "@/src/server"
 *
 * Server-only core modules (core/graph.ts emission/derivation) are pure
 * but need storage ports passed in by a server caller, so they are
 * deliberately NOT re-exported here — the server imports them directly.
 * The storage PORT TYPES are types-only and browser-safe, hence re-exported.
 */

export * from "./contracts.ts";
export * from "./plugin-entry-points.ts";
export * from "./notes.ts";
export * from "./widgets.ts";
export * from "./widget-fences.ts";
export { embedLearnerImage } from "./learner-image-svg.ts";
export * from "./ports.ts";
export * from "./chains.ts";
export * from "./source-organization.ts";
export * from "./chat-organization.ts";
export * from "./workspaces.ts";
export * from "./plugin-pages.ts";
export * from "./directory.ts";
export type { SiblingEntry, OrganizationV2, ItemKey, OrganizationAction as OrganizationActionV2 } from "./organization.ts";
export { chatKey, workspaceKey, pluginPageKey, canMoveFolderV2, folderIsEmpty as folderIsEmptyV2 } from "./organization.ts";
export * from "./topic-organization.ts";
export * from "./graph-filter.ts";
export * from "./source-selection.ts";
export * from "./source-label.ts";
export * from "./render-settings.ts";

export * from "./question-core.ts";
// The event bus (push architecture, 2026-10-02): vocabulary + emit/subscribe
// for every layer; the browser shell consumes the types + the runtime names
// through this barrel (shell law: pure core via @/src/core only).
export * from "./events.ts";
// clusters.ts (Louvain) is deliberately NOT re-exported: nothing in the
// shell runs community detection — the snapshot carries the partition
// from the server. Keeping it out keeps the heavy clustering deps out of the
// client bundle (verified 2026-09-13: chunks contained it while this
// line existed). Same logic as layout-settle.ts below.
export * from "./layout.ts";
export * from "./plan-tree.ts";
export * from "./phases.ts";
export * from "./pending.ts";
export * from "./prompt-segments.ts";
export * from "./teaching-styles.ts";
export * from "./math-delims.ts";
// Wave B (owner-approved 2026-09-26): the native record (LhMessage), the
// and the input-events contract — all
// pure logic, browser-safe.
export * from "./native-messages.ts";
export * from "./random-id.ts";
export { copyImmutableData } from "./immutable-data.ts";
export * from "./compaction.ts";
export * from "./input-events.ts";
export { parseFilePaths, quoteFilePath, filePathLabel, isDirectoryReference, directoryReferencePath } from "./file-paths.ts";
export type { FilePathPart } from "./file-paths.ts";
export * from "./citations.ts";
export { parseComposerTokens } from "./composer-tokens.ts";
export type { ComposerToken } from "./composer-tokens.ts";
// Wave D (owner-approved 2026-09-26): the client view model — the grouping
// canon (one continuous assistant document, step separators) ported from
// the deleted server projection to the client side. Pure, browser-safe.
export * from "./view.ts";
export * from "./tool-parts.ts";
export * from "./answer-presentation.ts";
export * from "./prices.ts";
export * from "./context-usage.ts";
export type { ChatGPTStatus, ChatGPTControlBridge } from "./contracts/chatgpt.ts";
export { NATIVE_SUBSCRIPTIONS } from "./contracts/subscriptions.ts";
export type { NativeSubscriptionProviderId, NativeSubscriptionLogicalId, NativeSubscriptionStatus, NativeSubscriptionSnapshot, NativeSubscriptionScope, NativeSubscriptionControlBridge, SubscriptionInteraction, SubscriptionPrompt } from "./contracts/subscriptions.ts";
export * from "./cost-summary.ts";
export { CLAUDE_CODE_PROVIDER, CLAUDE_CODE_MINIMUM_VERSION, CLAUDE_CODE_MODEL_ALIASES, type ClaudeCodeStatus } from "./contracts/claude-code.ts";
export { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_MINIMUM_VERSION, isAntigravitySideContinuationUnavailable, type AntigravityStatus } from "./contracts/antigravity.ts";
export { parseAntigravityVersion } from "./antigravity-version.ts";
export * from "./fuzzy.ts";
// settings.ts + settings-resolution.ts (settings-storage wave, 2026-09-19):
// the user-settings record's shape/sanitizer (pure) and its fully-resolved
// view. Browser-safe — the Wave-4 panel imports these directly.
export * from "./settings.ts";
export * from "./file-access.ts";
// themes.ts (theme wave, 2026-11-04): the 12-color theme vocabulary, the
// presets and the theme → CSS-token adapter — pure, shared by the layout,
// the provider, Settings and the themes API.
export * from "./themes.ts";
export * from "./theme-styles.ts";
export * from "./theme-migration.ts";
export * from "./theme-patch.ts";
export * from "./dictation.ts";
export * from "./local-stt.ts";
// graph-deletion.ts (wave 6): the whole module is PURE but storage-port
// driven — the deletion RUNS server-side only. The shell needs exactly one
// two type-only things from it: the ChatDeleteMode union (the delete
// dialog's two-option design + the DELETE query param) and the stats
// shape its success line describes, hence this type-only re-export.
export type { ChatDeleteMode, ChatDeletionStats } from "./graph-deletion.ts";
export * from "./settings-resolution.ts";
export * from "./search.ts"; // search port (search wave, 2026-09-20)
export * from "./session-find.ts";
export * from "./session-navigation.ts";
export * from "./chat-cut.ts";
// auth-keys.ts (auth-keys wave, 2026-09-19): the curated key catalog +
// shape rules + masking — pure, browser-safe (the auth page binds to the
// /api/keys routes built on it).
export * from "./auth-keys.ts";
// keyboard.ts: the shortcut registry + binding normalization (pure, browser-safe).
export * from "./keyboard.ts";
export * from "./plugin-shortcuts.ts";
export * from "./coverage.ts";
// session-markdown.ts (2026-09-27 engine; first consumer 2026-10-06): the
// ONE session→markdown formatter — the extractor's view and the user-facing
// export share it. Pure, browser-safe.
export * from "./session-markdown.ts";
// side-chat.ts (shared side conversations): ask-input validation,
// thread lookup and the side model's lesson document. Pure, browser-safe.
export * from "./side-chat.ts";
export * from "./plugins.ts";
export * from "./plugin-modes.ts";
export type { StoreCatalogPlugin, StoreCatalogRepository, StoreCatalogResult, StorePluginMode, StoreRegistryPlugin } from "./plugin-store-catalog.ts";
export * from "./study-time.ts";
export { normalizePluginIcon } from "./plugin-icon.ts";
export { COMMUNITY_CREDIT_URL, COMMUNITY_SECURITY_URL, COMMUNITY_README_IMAGE_COUNT, communityListingReport, communityReadmeBase, communityReadmeImagePath, communitySource, type CommunityOffer, type CommunityReadme } from "./community-catalog.ts";
export { pluginVersionLabel, type PluginUpdateSettings } from "./plugin-update-settings.ts";
export * from "./plugin-questions.ts";
export * from "./plugin-problems.ts";
export * from "./plugin-view-context.ts";
export * from "./plugin-submissions.ts";
export type * from "./plugin-ui.ts";
export type * from "./plugin-tree.ts";
export * from "./plugin-agents.ts";
export * from "./sync.ts";
export * from "./restore-gate.ts";
export * from "./glass-refraction.ts";
export * from "./dither.ts";
export * from "./ascii.ts";
