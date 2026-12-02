"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Command } from "cmdk";
import { SearchIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { shortAgo } from "@/components/session-time";
import { filterPalette, paletteItems, PALETTE_GROUPS, type PaletteItem } from "@/components/palette-items";
import { bindingForAction, formatBinding, kbdEventForAction, type ChatListItem, type PracticeSummary, type VideoSummary } from "@/src/core";

/** ⌘K: every action and place in the app, over whatever you are doing. */
export function CommandPalette() {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [chats, setChats] = useState<ChatListItem[]>([]);
	const [practice, setPractice] = useState<PracticeSummary[]>([]);
	const [videos, setVideos] = useState<VideoSummary[]>([]);
	const inputRef = useRef<HTMLInputElement>(null);
	const router = useRouter();
	const pathname = usePathname();
	const { open: openSettings } = useSettingsDialog();

	useEffect(() => {
		const onOpen = () => {
			setQuery("");
			setOpen(true);
			void fetch("/api/chats", { cache: "no-store" })
				.then((r) => r.json() as Promise<{ chats: ChatListItem[] }>)
				.then((d) => setChats(d.chats))
				.catch(() => {});
			void fetch("/api/practice", { cache: "no-store" })
				.then((r) => r.json() as Promise<{ sets: PracticeSummary[] }>)
				.then((d) => setPractice(d.sets ?? []))
				.catch(() => {});
			void fetch("/api/videos", { cache: "no-store" })
				.then((r) => r.json() as Promise<{ videos: VideoSummary[] }>)
				.then((d) => setVideos(d.videos ?? []))
				.catch(() => {});
		};
		const name = kbdEventForAction("command-palette");
		window.addEventListener(name, onOpen);
		return () => window.removeEventListener(name, onOpen);
	}, []);

	const keys = useMemo(() => {
		const k = (a: Parameters<typeof bindingForAction>[0]) => {
			const b = bindingForAction(a);
			return b ? formatBinding(b) : undefined;
		};
		return { new: k("new-session"), sidebar: k("toggle-sidebar"), settings: k("open-settings"), graph: k("jump-graph") };
	}, []);
	const items = useMemo(() => paletteItems({ chats, practice, videos, pathname, keys, when: (iso) => shortAgo(iso) }), [chats, practice, videos, pathname, keys]);
	const shown = useMemo(() => filterPalette(items, query), [items, query]);

	const close = useCallback(() => setOpen(false), []);
	const run = useCallback((item: PaletteItem) => {
		setOpen(false);
		const e = item.effect;
		if (e.kind === "navigate") router.push(e.href);
		else if (e.kind === "event") window.dispatchEvent(new CustomEvent(e.name));
		else if (e.kind === "settings") openSettings(e.section);
		else {
			const a = document.createElement("a");
			a.href = e.href;
			a.download = "";
			document.body.appendChild(a);
			a.click();
			a.remove();
		}
	}, [router, openSettings]);
	const startLesson = useCallback(() => {
		const topic = query.trim();
		if (!topic) return;
		setOpen(false);
		router.push(`/chat/new?topic=${encodeURIComponent(topic)}`);
	}, [query, router]);

	return (
		<HostDialog
			open={open}
			onClose={() => { close(); return "closed"; }}
			aria-label="Command palette"
			initialFocusRef={inputRef}
			backdropProps={{ className: "fixed inset-0 flex items-start justify-center bg-[rgba(20,17,15,0.45)] pt-[12vh]", "data-testid": "palette-backdrop" }}
			frame={<div data-testid="command-palette" className="mx-4 w-full max-w-[600px] overflow-hidden rounded-lg border border-border bg-card text-card-foreground" />}
		>
			<Command shouldFilter={false} loop label="Command palette">
				<div className="flex items-center gap-3 border-b border-border px-4">
				<SearchIcon aria-hidden className="size-4 shrink-0 text-jlt-faint" />
				<Command.Input
					ref={inputRef}
					value={query}
					onValueChange={setQuery}
					placeholder="Search or run a command"
					onKeyDown={(e) => {
						if (e.key === "Enter" && shown.length === 0) {
							e.preventDefault();
							startLesson();
						}
					}}
					className="w-full border-0 bg-transparent py-3.5 font-ui text-base text-foreground outline-none placeholder:text-jlt-faint"
				/>
				</div>
				<Command.List className="max-h-[360px] overflow-y-auto p-1.5">
					{shown.length === 0 && query.trim() && (
						<div className="px-3 py-4 font-ui text-sm text-jlt-mute" data-testid="palette-start-lesson">
							Press ↵ to start a lesson on “{query.trim()}”
						</div>
					)}
					{PALETTE_GROUPS.map((group) => {
						const rows = shown.filter((i) => i.group === group);
						if (rows.length === 0) return null;
						return (
							<Command.Group key={group} heading={group} className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:font-ui [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-jlt-faint">
								{rows.map((item) => (
									<Command.Item
										key={item.id}
										value={item.id}
										onSelect={() => run(item)}
										className="flex cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 font-ui text-sm text-jlt-strong data-[selected=true]:bg-jlt-active data-[selected=true]:text-foreground"
									>
										<span className="min-w-0 flex-1 truncate">{item.label}</span>
										{item.keys ? (
											<span className="shrink-0 rounded-[3px] border border-border px-1.5 font-mono text-[11px] text-jlt-mute">{item.keys}</span>
										) : item.meta ? (
											<span className="shrink-0 font-mono text-[11px] text-jlt-faint">{item.meta}</span>
										) : null}
									</Command.Item>
								))}
							</Command.Group>
						);
					})}
				</Command.List>
				<div className="flex gap-4 border-t border-border px-3.5 py-2 font-ui text-xs text-jlt-faint">
					<span><kbd className="mr-1 font-mono text-[11px] text-jlt-mute">↵</kbd>Open</span>
					<span><kbd className="mr-1 font-mono text-[11px] text-jlt-mute">↑↓</kbd>Move</span>
					<span><kbd className="mr-1 font-mono text-[11px] text-jlt-mute">esc</kbd>Close</span>
				</div>
			</Command>
		</HostDialog>
	);
}
