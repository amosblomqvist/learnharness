"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SetupFailed, setupShown, useRequestFeature, useRuntimeStatus } from "@/components/runtime-status";
import { MAX_VOICE_UPLOAD_BYTES, addVoice, deleteVoice, useVoices } from "@/components/videos/video-api";
import type { VoiceSummary } from "@/src/core";
import { SettingsGroup, SettingsRow } from "./controls";

/** Settings → Voice: cloned voices for video narration (ZONOS3-Mini). The tools download only
 *  when asked; then each voice is a name and a clip, of which only the fingerprint is kept. */

type RuntimeStatus = NonNullable<ReturnType<typeof useRuntimeStatus>>;
const MAX_VOICES = 4;
const NOTE = "font-ui text-[13px] text-jlt-mute";
const INPUT = "h-7 w-56 min-w-0 rounded-sm border border-border bg-background px-1.5 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50";
const CLIP_ACCEPT = ".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a";

const message = (e: unknown) => (e instanceof TypeError ? "Couldn't reach the app's server." : e instanceof Error ? e.message : String(e));

/** What the voice tools still have to download, and whether that includes dictation's model. */
function voiceDownload(status: RuntimeStatus): { gb: string; dictationModel: boolean } {
	const model = status.pieces.find((p) => p.id === "whisper-model");
	const dictationModel = !!model && !model.own && model.state !== "ready";
	// The dictation model is named on its own line, so the total leaves it out.
	return { gb: ((status.needBytes.voice - (dictationModel ? model.totalBytes : 0)) / 1e9).toFixed(1), dictationModel };
}

function VoiceSetup({ status }: { status: RuntimeStatus }) {
	const { pending, request } = useRequestFeature("voice");
	const stage = status.stage.voice;
	if (stage === "failed") return <div role="alert" className={NOTE}><SetupFailed reason={status.failure.voice} /></div>;
	if (stage === "setting-up") return <p role="status" className={NOTE}>{`Setting up… (${status.percent.voice}%)`}</p>;
	if (stage !== "needs-choice") return null;
	const { gb, dictationModel } = voiceDownload(status);
	return (
		<div data-testid="voice-setup-card" className="rounded-md border border-border bg-jlt-sunk px-3 py-2.5 font-ui text-[13px] text-jlt-strong">
			<p>{`Cloned voices need about ${gb} GB of tools.`}{dictationModel && <><br />(plus the 1.6 GB dictation model, used to time the words)</>}</p>
			<Button type="button" size="xs" variant="outline" className="mt-2.5 cursor-pointer" disabled={pending} onClick={request}>Download voice tools</Button>
		</div>
	);
}

function VoiceList({ voices, ready }: { voices: VoiceSummary[]; ready: boolean }) {
	const [deleting, setDeleting] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const remove = async (id: string) => {
		setDeleting(id);
		setError(null);
		try { await deleteVoice(id); } catch (e) { setError(message(e)); } finally { setDeleting(null); }
	};
	return (
		<SettingsGroup label="Voices" testid="group-voices">
			{voices.map((v) => (
				<SettingsRow key={v.id} label={v.name} hint={ready ? "Ready" : undefined} testid={`voice-${v.id}`}>
					<Button type="button" size="xs" variant="outline" className="cursor-pointer" disabled={deleting !== null} onClick={() => void remove(v.id)}>Delete</Button>
				</SettingsRow>
			))}
			{error && <p role="alert" className="text-[12.5px] text-error">{error}</p>}
		</SettingsGroup>
	);
}

function AddVoice({ full }: { full: boolean }) {
	const [name, setName] = useState("");
	const [file, setFile] = useState<File | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Bumped after a save, so the (uncontrolled) inputs start empty again.
	const [round, setRound] = useState(0);
	const clip = useRef<HTMLInputElement>(null);
	const pick = (picked: File | undefined) => {
		setError(null);
		if (picked && picked.size > MAX_VOICE_UPLOAD_BYTES) { setFile(null); setError("That file is over 25 MB."); return; }
		setFile(picked ?? null);
	};
	const canSave = !!name.trim() && !!file && !busy && !full;
	const save = async () => {
		if (!canSave || !file) return;
		setBusy(true);
		setError(null);
		try {
			await addVoice(name.trim(), file);
			setName("");
			setFile(null);
			setRound((n) => n + 1);
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<SettingsGroup label="Add a voice" testid="group-add-voice">
			<SettingsRow label="Name" testid="row-voice-name">
				<input key={`name-${round}`} type="text" aria-label="Name" defaultValue="" onInput={(e) => setName(e.currentTarget.value)} className={INPUT} />
			</SettingsRow>
			<div className="flex items-center gap-3 border-b border-border py-2.5">
				<input ref={clip} key={`file-${round}`} type="file" accept={CLIP_ACCEPT} hidden onChange={(e) => pick(e.currentTarget.files?.[0])} />
				<Button type="button" size="xs" variant="outline" className="cursor-pointer" onClick={() => clip.current?.click()}>Upload a 60-second mp3…</Button>
				<span className="min-w-0 truncate text-[12.5px] text-jlt-mute">{file ? file.name : "(mp3, wav or m4a; 10–60 seconds)"}</span>
			</div>
			<div className="flex items-center gap-3 pt-1">
				<Button type="button" size="xs" variant="outline" className="cursor-pointer" disabled={!canSave} onClick={() => void save()}>Save voice</Button>
				{full && <span className="text-[12.5px] text-jlt-mute">{`You can keep up to ${MAX_VOICES} voices. Delete one first.`}</span>}
			</div>
			{error && <p role="alert" className="text-[12.5px] text-error">{error}</p>}
		</SettingsGroup>
	);
}

export function VoicePage() {
	const status = useRuntimeStatus();
	const voices = useVoices();
	if (!setupShown(status)) return null;
	if (!status.supported) return <p className={NOTE}>Cloned voices need a Mac with Apple silicon.</p>;
	const ready = status.stage.voice === "ready";
	return (
		<div data-testid="group-voice">
			{voices && voices.length > 0 && <VoiceList voices={voices} ready={ready} />}
			{ready ? <AddVoice full={(voices?.length ?? 0) >= MAX_VOICES} /> : <VoiceSetup status={status} />}
		</div>
	);
}
