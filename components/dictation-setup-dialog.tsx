"use client";

import { useEffect, useRef, useState } from "react";
import type { AuthKeyStatus, DictationEngineId } from "@/src/core";
import type { LayerId } from "@/components/interaction-layers";
import { DICTATION_KEY_IDS, dictationSetupReady } from "@/components/dictation-engines";
import { useDictationLanguage } from "@/components/dictation-preference";
import { useDictationActive } from "@/components/dictation-state";
import { DictationGroup, dictationRowForEngine } from "@/components/settings/dictation-group";
import { changeAuthKey } from "@/components/settings/key-table-row";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";
import { SetupDialogFrame } from "@/components/setup-dialog-frame";

/** An explicit Dictate command opens setup instead of starting an unconfigured
 * recorder. The only Done action is to close; the next start is up to the learner. */
export function DictationSetupDialog({ ownerId, returnFocusTarget, onClose }: {
	ownerId: LayerId | null;
	returnFocusTarget?: HTMLElement;
	onClose: () => void;
}) {
	const preference = useDictationLanguage();
	const { selectedEngine: engine, loadConfig, saving, error } = preference;
	const engineFocus = useRef<HTMLButtonElement>(null);
	const active = useDictationActive();
	const [openRow, setOpenRow] = useState<string | null>(null);
	const [localReady, setLocalReady] = useState(false);
	const [keys, setKeys] = useState<{ statuses: AuthKeyStatus[] | null; engine: DictationEngineId | null; pending: boolean; failed: boolean }>(
		{ statuses: null, engine: null, pending: false, failed: false });
	const [writingKey, setWritingKey] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const keyEngine = engine != null && engine in DICTATION_KEY_IDS;
	useEffect(() => {
		setOpenRow(row => row === dictationRowForEngine(engine) ? row : null);
	}, [engine]);
	useEffect(() => {
		// Selecting Deepgram in this dialog is a settings write; the write
		// envelope is not a fresh observation of the effective credential.
		if (engine === "deepgram" && !saving && !error) void loadConfig(true).catch(() => {});
	}, [engine, loadConfig, saving, error]);
	useEffect(() => {
		if (!keyEngine || !engine) return;
		const requestedEngine = engine;
		let controller: AbortController | undefined;
		function refresh() {
			controller?.abort();
			controller = new AbortController();
			const { signal } = controller;
			setKeys(current => ({ ...current, pending: true, failed: false }));
			void (async () => {
				try {
					const response = await fetch("/api/keys", { cache: "no-store", signal });
					const body = await response.json() as { keys?: AuthKeyStatus[] };
					if (!response.ok || !Array.isArray(body.keys)) throw new Error("Could not check dictation credentials");
					if (!signal.aborted) setKeys({ statuses: body.keys, engine: requestedEngine, pending: false, failed: false });
				} catch {
					if (!signal.aborted) setKeys(current => ({ ...current, pending: false, failed: true }));
				}
			})();
		}
		refresh();
		const off = onSettingsSaved(section => { if (section === "keys") refresh(); });
		return () => { controller?.abort(); off(); };
	}, [attempt, engine, keyEngine]);

	async function writeKey(id: string, value?: string) {
		setWritingKey(true);
		try {
			const error = await changeAuthKey(id, value);
			if (!error) notifySettingsSaved("keys");
			return error;
		} finally { setWritingKey(false); }
	}
	const engineReady = engine === "deepgram"
		? preference.deepgramKeyPresent === true
		: dictationSetupReady(engine, preference.section, keys.pending || keys.failed || keys.engine !== engine ? null : keys.statuses, localReady);
	const ready = !active && !preference.saving && !preference.error && !writingKey && engineReady;

	return <SetupDialogFrame title="Set up dictation" testid="dictation-setup-dialog" ownerId={ownerId} onClose={onClose}
		initialFocusRef={engineFocus} returnFocusTarget={returnFocusTarget} cycleControls>
		<div className="min-h-0 overflow-y-auto px-6 py-5">
			<DictationGroup setup engine={engine} statuses={keys.statuses} engineFocus={engineFocus} openRow={openRow}
				toggleEditor={row => setOpenRow(current => current === row ? null : row)}
				foldEditor={row => setOpenRow(current => current === row ? null : current)}
				saveKey={writeKey} deleteKey={writeKey} onLocalModelReady={setLocalReady} />
			{keyEngine && keys.failed && <p role="alert" className="mt-2 text-xs text-destructive">
				Could not check dictation credentials. <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Retry</button>
			</p>}
		</div>
		<footer className="flex shrink-0 justify-end border-t border-border px-6 py-3">
			<button type="button" data-testid="dictation-setup-done" disabled={!ready} onClick={onClose}
				className="rounded-sm border border-border px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground disabled:opacity-40">Done</button>
		</footer>
	</SetupDialogFrame>;
}
