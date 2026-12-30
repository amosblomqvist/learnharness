/**
 * GET /api/settings — THE user settings record (settings-storage wave,
 * 2026-09-19): the whole delta record at data/settings.json (config.
 * SETTINGS_FILE, via the SettingsStore port). Non-secret by construction —
 * secrets live in auth.json / .env.local and never enter this record.
 *
 *   GET → 200 {settings} (the sanitized delta record — absent keys mean
 *         "factory default", never guessed server-side) or 200
 *         {settings: null} on first boot.
 *
 * Section writes go through PUT /api/settings/[section]; the chat defaults
 * also remain writable via the legacy /api/settings/defaults alias.
 * Resolution to concrete values is the client's/core's job
 * (core/settings-resolution.ts resolveSettings — browser-safe). The response
 * also carries a non-persisted dictationEngine selection (or null) resolved
 * with live legacy Deepgram key presence.
 */

import { readSettingsSnapshot, fileAccessConfigurationError, keyValue, serverLocale, serverTranslateFor } from "@/src/server";
import { selectedDictationEngine } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET() {
	const fileAccessError = fileAccessConfigurationError(serverTranslateFor(serverLocale()));
	const { settings, dictationRoutingValid } = readSettingsSnapshot();
	// Runtime selection, not part of the saved record: only an explicit
	// choice or an existing Deepgram key enables dictation. Reconfirmed
	// by the recorder before it captures any audio.
	const deepgramKeyPresent = dictationRoutingValid && Boolean(keyValue("DEEPGRAM_API_KEY")?.trim());
	const dictationEngine = dictationRoutingValid
		? selectedDictationEngine(settings?.dictation?.engine, deepgramKeyPresent)
		: undefined;
	// Use the same lookup to rule out missing setup without minting a token
	// on the critical path or asking for microphone permission first.
	return Response.json({ settings, dictationEngine, ...(dictationEngine === "deepgram" ? { deepgramKeyPresent } : {}),
		...(fileAccessError ? { fileAccessError } : {}) }, { headers: { "Cache-Control": "no-store" } });
}
