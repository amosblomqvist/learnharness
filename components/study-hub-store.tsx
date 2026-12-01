"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import type { PluginModeMetadata } from "@/src/core";
import {
	DefaultModeBanner,
	DifficultyDots,
	getModeIcon,
	getModeKey,
} from "@/components/study-hub-catalog";
import {
	AlertCircleIcon,
	AlertTriangleIcon,
	ArrowRightIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	DownloadIcon,
	Loader2Icon,
	PlayIcon,
	RefreshCwIcon,
} from "lucide-react";

export interface StorePluginMode extends Omit<PluginModeMetadata, "pluginId"> {
	pluginId?: string;
}

export interface StoreCatalogPlugin {
	id: string;
	name: string;
	version: string;
	minAppVersion: string;
	description?: string;
	author?: string;
	path: string;
	readmePath?: string;
	tarballUrl?: string;
	image?: string;
	tags?: string[];
	capabilities?: string[];
	modes?: StorePluginMode[];
	sourceId: string;
	sourceUrl: string;
	sourceLabel?: string;
	resolvedBranch?: string;
	compatible: boolean;
	installable: boolean;
	isCoreConflict: boolean;
	installedVersion: string | null;
	installedEnabled: boolean;
	installedSourceUrl: string | null;
	updateAvailable: boolean;
	restartRequired: boolean;
}

export interface StoreCatalogRepository {
	id: string;
	url: string;
	label?: string;
	resolvedBranch?: string;
	error?: string;
	plugins: StoreCatalogPlugin[];
}

export interface StoreCatalogResult {
	repositories: StoreCatalogRepository[];
	plugins: StoreCatalogPlugin[];
}

export interface StoreInstallResult {
	ok: true;
	pluginId: string;
	restartRequired: boolean;
}

export interface StoreModeItem {
	key: string;
	plugin: StoreCatalogPlugin;
	mode: PluginModeMetadata;
}

export interface ActivePluginEntry {
	info: { id: string; enabled: boolean; manifest?: import("@/src/core").PluginManifest };
	phase: string;
	error?: string;
}

export type StoreCardActionState =
	| { kind: "core-conflict" }
	| { kind: "incompatible"; minAppVersion: string }
	| { kind: "not-installable" }
	| { kind: "restart-required" }
	| { kind: "installing" }
	| { kind: "updating" }
	| { kind: "activating" }
	| { kind: "activation-error"; message: string }
	| { kind: "update"; differentSource: boolean }
	| { kind: "enable-and-launch" }
	| { kind: "launch"; hasRenderer: boolean; pluginError?: string }
	| { kind: "install"; differentSource: boolean };

/** Resolve remote image URLs safely: only allow http(s) or data URLs before installation. */
export function resolveRemoteModeImage(rawImage?: string): string | null {
	if (!rawImage) return null;
	if (rawImage.startsWith("http://") || rawImage.startsWith("https://") || rawImage.startsWith("data:")) {
		return rawImage;
	}
	return null;
}

export function flattenStoreModes(plugins: readonly StoreCatalogPlugin[]): StoreModeItem[] {
	const items: StoreModeItem[] = [];
	for (const plugin of plugins) {
		for (const rawMode of plugin.modes ?? []) {
			const modeId = rawMode.id;
			const pluginId = rawMode.pluginId ?? plugin.id;
			const mode: PluginModeMetadata = {
				...rawMode,
				pluginId,
			};
			items.push({
				key: `${plugin.sourceId}:${plugin.id}:${modeId}`,
				plugin,
				mode,
			});
		}
	}
	return items;
}

export function resolveStoreCardActionState(params: {
	plugin: StoreCatalogPlugin;
	mode: PluginModeMetadata;
	activePlugins: readonly ActivePluginEntry[];
	activeModeRenderers: readonly { pluginId: string; modeId: string }[];
	activeManager?: { getModeRenderer?(pluginId: string, modeId: string): unknown } | null;
	installingPluginIds: ReadonlySet<string>;
	updatingPluginIds: ReadonlySet<string>;
	activatingPlugins: Readonly<Record<string, { modeId?: string; reloadSettled: boolean }>>;
	activationErrors: Readonly<Record<string, string>>;
	restartRequiredPluginIds: ReadonlySet<string>;
}): StoreCardActionState {
	const {
		plugin,
		mode,
		activePlugins,
		activeModeRenderers,
		activeManager,
		installingPluginIds,
		updatingPluginIds,
		activatingPlugins,
		activationErrors,
		restartRequiredPluginIds,
	} = params;

	if (plugin.isCoreConflict) {
		return { kind: "core-conflict" };
	}
	if (!plugin.compatible) {
		return { kind: "incompatible", minAppVersion: plugin.minAppVersion };
	}
	if (!plugin.installable) {
		return { kind: "not-installable" };
	}
	if (plugin.restartRequired || restartRequiredPluginIds.has(plugin.id)) {
		return { kind: "restart-required" };
	}
	if (installingPluginIds.has(plugin.id)) {
		return { kind: "installing" };
	}
	if (updatingPluginIds.has(plugin.id)) {
		return { kind: "updating" };
	}
	if (activatingPlugins[plugin.id]) {
		return { kind: "activating" };
	}
	const activationError = activationErrors[plugin.id];
	if (activationError) {
		return { kind: "activation-error", message: activationError };
	}

	const livePlugin = activePlugins.find(p => p.info.id === plugin.id);
	const isInstalled = Boolean(livePlugin || plugin.installedVersion);
	const isEnabled = livePlugin
		? (livePlugin.info.enabled && livePlugin.phase !== "disabled")
		: plugin.installedEnabled;
	const differentSource = Boolean(plugin.installedSourceUrl && plugin.installedSourceUrl !== plugin.sourceUrl);

	if (plugin.updateAvailable) {
		return { kind: "update", differentSource };
	}
	if (isInstalled && !isEnabled) {
		return { kind: "enable-and-launch" };
	}
	if (isInstalled && isEnabled) {
		const hasRenderer = activeModeRenderers.some(
			r => r.pluginId === plugin.id && r.modeId === mode.id
		) || (activeManager?.getModeRenderer?.(plugin.id, mode.id) !== undefined);
		const pluginError = livePlugin?.phase === "error"
			? (livePlugin.error ?? "Plugin encountered an error")
			: undefined;
		return { kind: "launch", hasRenderer, pluginError };
	}

	return { kind: "install", differentSource };
}

interface StudyHubStoreCardProps {
	item: StoreModeItem;
	actionState: StoreCardActionState;
	isLaunching: boolean;
	isConfirmingOverwrite: boolean;
	onRequestConfirmOverwrite: (key: string | null) => void;
	onOpenReadme: (item: StoreModeItem) => void;
	onInstall: (item: StoreModeItem, isUpdate: boolean) => void;
	onEnableAndLaunch: (item: StoreModeItem) => void;
	onLaunch: (mode: PluginModeMetadata) => void;
	style?: React.CSSProperties;
}

export function StudyHubStoreCard({
	item,
	actionState,
	isLaunching,
	isConfirmingOverwrite,
	onRequestConfirmOverwrite,
	onOpenReadme,
	onInstall,
	onEnableAndLaunch,
	onLaunch,
	style,
}: StudyHubStoreCardProps) {
	const { plugin, mode } = item;
	const IconComponent = getModeIcon(mode.icon);
	const [imageFailed, setImageFailed] = useState(false);

	const imageUrl = resolveRemoteModeImage(mode.image || plugin.image);
	const hasImage = Boolean(imageUrl) && !imageFailed;
	const sourceLabel = plugin.sourceLabel || plugin.sourceUrl;
	const differentSource = Boolean(plugin.installedSourceUrl && plugin.installedSourceUrl !== plugin.sourceUrl);

	const renderStatusBadge = () => {
		switch (actionState.kind) {
			case "core-conflict":
				return (
					<span
						data-testid={`store-badge-core-conflict-${item.key}`}
						className="inline-flex items-center gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[10.5px] font-medium text-destructive"
					>
						Core conflict
					</span>
				);
			case "incompatible":
				return (
					<span
						data-testid={`store-badge-incompatible-${item.key}`}
						className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-400"
					>
						Requires v{actionState.minAppVersion}
					</span>
				);
			case "not-installable":
				return (
					<span
						data-testid={`store-badge-unavailable-${item.key}`}
						className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground"
					>
						Archive unavailable
					</span>
				);
			case "restart-required":
				return (
					<span
						data-testid={`store-badge-restart-${item.key}`}
						className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-400"
					>
						Restart required
					</span>
				);
			case "activation-error":
				return (
					<span
						data-testid={`store-badge-error-${item.key}`}
						title={actionState.message}
						className="inline-flex items-center gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[10.5px] font-medium text-destructive"
					>
						<AlertCircleIcon className="size-3" />
						<span>Unavailable</span>
					</span>
				);
			case "launch":
				return (
					<span
						data-testid={`store-badge-installed-${item.key}`}
						className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400"
					>
						<CheckCircle2Icon className="size-3" />
						<span>Installed</span>
					</span>
				);
			default:
				return null;
		}
	};

	const renderPrimaryAction = () => {
		if (isConfirmingOverwrite && (actionState.kind === "install" || actionState.kind === "update")) {
			const isUpdate = actionState.kind === "update";
			return (
				<div className="flex items-center gap-1.5 ml-auto" onClick={(e) => e.stopPropagation()}>
					<button
						type="button"
						onClick={() => {
							onRequestConfirmOverwrite(null);
							onInstall(item, isUpdate);
						}}
						data-testid={`store-confirm-overwrite-${item.key}`}
						className="text-[11px] font-medium py-1 px-2 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 cursor-pointer transition-colors"
					>
						Overwrite
					</button>
					<button
						type="button"
						onClick={() => onRequestConfirmOverwrite(null)}
						className="text-[11px] font-medium py-1 px-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/40 cursor-pointer transition-colors"
					>
						Cancel
					</button>
				</div>
			);
		}

		switch (actionState.kind) {
			case "core-conflict":
			case "incompatible":
			case "not-installable":
				return (
					<button
						type="button"
						disabled
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md flex items-center gap-1.5 text-muted-foreground/40 cursor-not-allowed pointer-events-none ml-auto"
					>
						<DownloadIcon className="size-3" />
						<span>Install</span>
					</button>
				);
			case "restart-required":
				return (
					<span
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 text-amber-600 dark:text-amber-400 flex items-center gap-1.5 ml-auto"
					>
						<RefreshCwIcon className="size-3" />
						<span>Restart required</span>
					</span>
				);
			case "installing":
				return (
					<button
						type="button"
						disabled
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md flex items-center gap-1.5 text-muted-foreground cursor-wait ml-auto"
					>
						<Loader2Icon className="size-3 animate-spin" />
						<span>Installing…</span>
					</button>
				);
			case "updating":
				return (
					<button
						type="button"
						disabled
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md flex items-center gap-1.5 text-muted-foreground cursor-wait ml-auto"
					>
						<Loader2Icon className="size-3 animate-spin" />
						<span>Updating…</span>
					</button>
				);
			case "activating":
				return (
					<button
						type="button"
						disabled
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md flex items-center gap-1.5 text-muted-foreground cursor-wait ml-auto"
					>
						<Loader2Icon className="size-3 animate-spin" />
						<span>Activating…</span>
					</button>
				);
			case "activation-error":
				return (
					<span
						data-testid={`store-action-${item.key}`}
						title={actionState.message}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 text-destructive flex items-center gap-1 ml-auto truncate max-w-[160px]"
					>
						<AlertCircleIcon className="size-3 shrink-0" />
						<span className="truncate">{actionState.message}</span>
					</span>
				);
			case "update":
				return (
					<button
						type="button"
						onClick={(e) => {
							e.stopPropagation();
							if (actionState.differentSource) {
								onRequestConfirmOverwrite(item.key);
							} else {
								onInstall(item, true);
							}
						}}
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md transition-colors flex items-center gap-1.5 text-primary hover:bg-muted/40 cursor-pointer ml-auto"
					>
						<RefreshCwIcon className="size-3" />
						<span>Update</span>
					</button>
				);
			case "enable-and-launch":
				return (
					<button
						type="button"
						onClick={(e) => {
							e.stopPropagation();
							onEnableAndLaunch(item);
						}}
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md transition-colors flex items-center gap-1.5 text-muted-foreground/80 hover:text-foreground hover:bg-muted/40 cursor-pointer ml-auto"
					>
						<PlayIcon className="size-3" />
						<span>Enable &amp; Launch</span>
					</button>
				);
			case "launch": {
				const disabled = !actionState.hasRenderer || Boolean(actionState.pluginError) || isLaunching;
				return (
					<button
						type="button"
						disabled={disabled}
						onClick={(e) => {
							e.stopPropagation();
							onLaunch(mode);
						}}
						data-testid={`store-action-${item.key}`}
						className={cn(
							"text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md transition-colors flex items-center gap-1.5 ml-auto",
							isLaunching
								? "text-muted-foreground cursor-wait"
								: disabled
									? "text-muted-foreground/40 cursor-not-allowed pointer-events-none"
									: "text-muted-foreground/70 hover:text-foreground hover:bg-muted/40 cursor-pointer"
						)}
					>
						{isLaunching ? (
							<>
								<Loader2Icon className="size-3 animate-spin text-muted-foreground" />
								<span>Launching...</span>
							</>
						) : (
							<>
								<span>Launch</span>
								<ArrowRightIcon className="size-3 text-muted-foreground/60" />
							</>
						)}
					</button>
				);
			}
			case "install":
				return (
					<button
						type="button"
						onClick={(e) => {
							e.stopPropagation();
							if (actionState.differentSource) {
								onRequestConfirmOverwrite(item.key);
							} else {
								onInstall(item, false);
							}
						}}
						data-testid={`store-action-${item.key}`}
						className="text-[11px] font-medium py-1 px-1.5 -mr-1.5 rounded-md transition-colors flex items-center gap-1.5 text-muted-foreground/80 hover:text-foreground hover:bg-muted/40 cursor-pointer ml-auto"
					>
						<DownloadIcon className="size-3" />
						<span>Install</span>
					</button>
				);
		}
	};

	const modeKey = getModeKey(mode.pluginId, mode.id);

	return (
		<div
			data-testid={`study-hub-store-card-${item.key}`}
			data-store-key={item.key}
			data-mode-key={modeKey}
			data-plugin-id={plugin.id}
			data-mode-id={mode.id}
			tabIndex={0}
			role="button"
			style={style}
			aria-label={`View details for ${mode.name}`}
			onClick={(e) => {
				if ((e.target as HTMLElement | null)?.closest?.("button")) {
					return;
				}
				onOpenReadme(item);
			}}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onOpenReadme(item);
				}
			}}
			className="group relative rounded-xl border border-border/60 bg-card hover:border-border hover:shadow-xs hover:bg-card/95 cursor-pointer transition-colors duration-150 flex flex-col justify-between text-left overflow-hidden h-full study-hub-card-enter"
		>
			<div className="relative w-full h-24 overflow-hidden border-b border-border/40 shrink-0 bg-muted/40">
				{hasImage ? (
					/* eslint-disable-next-line @next/next/no-img-element */
					<img
						src={imageUrl!}
						alt={mode.name}
						draggable={false}
						className="w-full h-full object-cover select-none pointer-events-none"
						onError={() => setImageFailed(true)}
					/>
				) : (
					<DefaultModeBanner mode={mode} iconName={mode.icon} />
				)}
			</div>

			<div className="p-3.5 sm:p-4 flex-1 flex flex-col justify-between space-y-2.5">
				<div className="space-y-1.5">
					<div className="flex items-start gap-2.5">
						<div className="flex size-7 items-center justify-center rounded-lg border border-border/40 bg-muted/25 text-foreground shrink-0 transition-colors mt-0.5">
							<IconComponent className="size-3.5 stroke-[1.5]" />
						</div>
						<div className="min-w-0 flex-1">
							<h3 className="font-medium text-foreground text-[13px] tracking-tight truncate leading-snug" title={mode.name}>
								{mode.name}
							</h3>
							{mode.category && (
								<p className="text-[11px] text-muted-foreground/70 truncate mt-0.5">
									{mode.category}
								</p>
							)}
						</div>
					</div>

					<p className="text-xs text-muted-foreground/80 line-clamp-2 leading-relaxed h-10 overflow-hidden">
						{mode.description}
					</p>
				</div>

				<div className="space-y-1.5">
					<div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
						<span className="inline-flex items-center rounded-md border border-border/50 bg-muted/30 px-1.5 py-0.5 font-medium text-muted-foreground truncate max-w-[140px]" title={`${plugin.name} v${plugin.version}`}>
							{plugin.name} v{plugin.version}
						</span>
						<span className="inline-flex items-center rounded-md border border-border/40 bg-muted/20 px-1.5 py-0.5 text-muted-foreground/80 truncate max-w-[130px]" title={sourceLabel}>
							{sourceLabel}
						</span>
						{renderStatusBadge()}
					</div>

					{differentSource && (
						<p
							data-testid={`store-different-source-${item.key}`}
							className="inline-flex items-center gap-1 text-[10.5px] text-amber-600 dark:text-amber-400"
						>
							<AlertTriangleIcon className="size-3 shrink-0" />
							<span className="truncate">Installed from {plugin.installedSourceUrl}</span>
						</p>
					)}

					<div className="h-5 overflow-hidden flex items-center gap-1.5 text-[11px]">
						{mode.difficulty && (
							<span
								data-slot="difficulty-badge"
								className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground/85 font-medium capitalize shrink-0"
							>
								<DifficultyDots difficulty={mode.difficulty} />
								<span>{mode.difficulty}</span>
							</span>
						)}
						{mode.activityType && (
							<>
								{mode.difficulty && <span className="text-border/60 shrink-0">·</span>}
								<span
									data-slot="activity-type-badge"
									className="text-[11px] text-muted-foreground/75 capitalize shrink-0"
								>
									{mode.activityType}
								</span>
							</>
						)}
						{mode.tags && mode.tags.slice(0, 2).map(tag => (
							<span
								key={tag}
								data-slot="tag-badge"
								className="text-[10.5px] font-mono text-muted-foreground/50 ml-0.5 truncate"
							>
								#{tag}
							</span>
						))}
					</div>
				</div>
			</div>

			<div className="h-10 px-3.5 sm:px-4 border-t border-border/40 flex items-center justify-between gap-2 mt-auto bg-muted/10 shrink-0">
				<span
					onClick={(e) => {
						e.stopPropagation();
						onOpenReadme(item);
					}}
					className="text-[11px] text-muted-foreground/70 hover:text-foreground transition-colors flex items-center gap-1.5 font-medium py-1 px-1.5 -ml-1.5 rounded-md hover:bg-muted/40 cursor-pointer"
				>
					<BookOpenIcon className="size-3 text-muted-foreground/60" />
					<span>Readme</span>
				</span>

				{renderPrimaryAction()}
			</div>
		</div>
	);
}
