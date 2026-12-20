import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { MenuShell } from "@/components/menu-shell";
import { useModelCatalog } from "@/components/model-catalog";
import { prettyModel } from "@/components/usage-format";
import { SettingsMenuTrigger, SettingsRow } from "./settings/controls";
import { ModelMenuList } from "./settings/model-menu";
import type { AgentSettings, StoryVoiceAction, StoryVoiceStatus } from "@/src/core";

const mb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6)).toLocaleString("en")} MB`;

/** The voice downloaded from inside the app. The status is read on mount, and again every second only while a download runs. */
export function useStoryVoice() {
	const [status, setStatus] = useState<StoryVoiceStatus>();
	const [failed, setFailed] = useState(false);
	const read = useCallback(async (action?: StoryVoiceAction["action"]) => {
		try {
			const res = await fetch(
				"/api/story-voice",
				action ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) } : undefined,
			);
			if (!res.ok) throw new Error(String(res.status));
			setStatus((await res.json()) as StoryVoiceStatus);
			setFailed(false);
		} catch {
			setFailed(true);
		}
	}, []);
	useEffect(() => void read(), [read]);
	const downloading = status?.status === "downloading";
	useEffect(() => {
		if (!downloading) return;
		const timer = setInterval(() => void read(), 1000);
		return () => clearInterval(timer);
	}, [downloading, read]);
	return { status, failed, act: (action: StoryVoiceAction["action"]) => void read(action) };
}

function Controls({ voice, card }: { voice: ReturnType<typeof useStoryVoice>; card?: boolean }) {
	const { status, act } = voice;
	if (!status) return null;
	switch (status.status) {
		case "missing":
			return (
				<Button type="button" size="xs" className="cursor-pointer" onClick={() => act("download")}>
					Download
				</Button>
			);
		case "failed":
			return (
				<Button type="button" size="xs" className="cursor-pointer" onClick={() => act("download")}>
					Retry
				</Button>
			);
		case "downloading":
			return (
				<Button type="button" size="xs" variant="ghost" className="cursor-pointer" onClick={() => act("cancel")}>
					Cancel
				</Button>
			);
		case "ready":
			// Keyed, so the focus of the Cancel button it replaces does not land on it. The chat's card has none.
			return card ? null : (
				<Button key="remove" type="button" size="xs" variant="ghost" className="cursor-pointer" onClick={() => act("remove")}>
					Remove
				</Button>
			);
		default:
			return null;
	}
}

function Detail({ voice, card }: { voice: ReturnType<typeof useStoryVoice>; card?: boolean }) {
	const { status, failed } = voice;
	if (!status) return <span role="status">{failed ? "Couldn’t read the voice status." : "Checking the voice…"}</span>;
	switch (status.status) {
		case "downloading": {
			const share = status.total ? Math.min(100, (status.bytes / status.total) * 100) : 0;
			return (
				<span className="block" role="status">
					<span className="block tabular-nums">
						Downloading {mb(status.bytes)} of {mb(status.total)}
					</span>
					<span className="mt-1 block h-1 w-48 max-w-full overflow-hidden rounded-full bg-muted">
						<span className="block h-full bg-foreground" style={{ width: `${share}%` }} />
					</span>
				</span>
			);
		}
		case "failed":
			return <span role="alert">{status.error ?? "The download failed."}</span>;
		case "ready":
			return <span role="status">{card ? "The voice is ready. Ask for the story again." : `Ready. ${mb(status.total)} on disk.`}</span>;
		default:
			return (
				<span>
					{card
						? `One download of about ${mb(status.total)}, then stories are spoken on this device.`
						: `Speaks stories on this device. About ${mb(status.total)}.`}
				</span>
			);
	}
}

/** The story writer's model: the tutor's own unless one is chosen here (agent.models.storyWriter). */
function StoryWriterRow({ agent, onAgentChange }: { agent: AgentSettings | undefined; onAgentChange: (next: AgentSettings) => void }) {
	const [open, setOpen] = useState(false);
	const anchor = useRef<HTMLSpanElement>(null);
	const { catalog } = useModelCatalog();
	const chosen = agent?.models?.storyWriter?.model;
	useEffect(() => {
		if (!open) return;
		const away = (e: PointerEvent) => {
			const target = e.target as Element;
			if (!anchor.current?.contains(target) && !target.closest("[data-lh-menu]")) setOpen(false);
		};
		document.addEventListener("pointerdown", away);
		return () => document.removeEventListener("pointerdown", away);
	}, [open]);
	const write = (writer: NonNullable<AgentSettings["models"]>["storyWriter"]) => {
		const { storyWriter: _, ...rest } = agent?.models ?? {};
		onAgentChange({ ...agent, models: { ...rest, ...(writer ? { storyWriter: writer } : {}) } });
	};
	return (
		<SettingsRow label="Story writer" testid="row-story-writer" hint="The model that writes the scenes of a story.">
			<span ref={anchor} className="relative flex items-center gap-2">
				{chosen && (
					<Button type="button" size="xs" variant="ghost" className="cursor-pointer" onClick={() => write(undefined)}>
						Same as the tutor
					</Button>
				)}
				<SettingsMenuTrigger
					value={chosen ? prettyModel(chosen.id) : "Same as the tutor"}
					aria-label="Story writer model"
					aria-expanded={open}
					data-testid="story-writer-model"
					title={chosen ? `${chosen.provider}:${chosen.id}` : undefined}
					className="min-w-20"
					onClick={() => setOpen(!open)}
				/>
				{open && (
					<MenuShell
						preferredSide="down"
						anchorTestid="story-writer-model"
						testid="story-writer-menu"
						onClose={() => {
							setOpen(false);
							return "closed";
						}}
						menuClass="flex w-[22rem] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					>
						<ModelMenuList
							models={catalog?.models}
							effectiveId={chosen?.id}
							effectiveProvider={chosen?.provider}
							onPick={(entry) => {
								write({ ...agent?.models?.storyWriter, model: { provider: entry.provider, id: entry.id } });
								setOpen(false);
							}}
							footer="Only the story writer uses this model"
						/>
					</MenuShell>
				)}
			</span>
		</SettingsRow>
	);
}

/** The settings rows: the voice, and the writer. Hidden where the build has no voice program. */
export function StoryVoiceSettings({
	agent,
	onAgentChange,
}: {
	agent: AgentSettings | undefined;
	onAgentChange: (next: AgentSettings) => void;
}) {
	const voice = useStoryVoice();
	if (!voice.status || voice.status.status === "unavailable") return null;
	return (
		<>
			<SettingsRow
				label="Story voice"
				testid="row-story-voice"
				hint={
					<>
						<span className="block">The voice that reads stories aloud while they are drawn.</span>
						<Detail voice={voice} />
						<span className="mt-1 block">The word-timing model is for non-commercial use.</span>
					</>
				}
			>
				<Controls voice={voice} />
			</SettingsRow>
			<StoryWriterRow agent={agent} onAgentChange={onAgentChange} />
		</>
	);
}

/** The card a story request leaves in the chat when the voice is not downloaded. */
export function StoryNeedsVoiceCard() {
	const voice = useStoryVoice();
	return (
		<div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm" data-testid="story-needs-voice">
			<div className="min-w-0 flex-1">
				<strong className="font-medium">{voice.status?.status === "ready" ? "Story voice" : "Stories need a voice"}</strong>
				<p className="text-xs text-muted-foreground">
					<Detail voice={voice} card />
				</p>
			</div>
			<Controls voice={voice} card />
		</div>
	);
}
