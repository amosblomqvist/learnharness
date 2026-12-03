"use client";
/**
 * Fork-owned Settings → Providers sections for the T3 Code-style model picker:
 *  1. Unified Accounts & Instances (one generic model across Claude Code, Antigravity,
 *     and ChatGPT: display name, accent color -> derived icon badge, provider-specific settings).
 *  2. Model Picker Visibility, Order & Favorites (per provider/account search, "All" toggle,
 *     denylist `hiddenModels`, drag-to-reorder `modelOrder`, and star toggles).
 */
import { useMemo, useState } from "react";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	GripVerticalIcon,
	PlusIcon,
	RefreshCwIcon,
	SearchIcon,
	StarIcon,
} from "lucide-react";
import {
	ACCOUNT_BADGE_COLORS,
	ANTIGRAVITY_PROVIDER,
	badgeLetterFromName,
	CHATGPT_PROVIDER,
	CLAUDE_CODE_PROVIDER,
	DEFAULT_ACCOUNT_ID,
	defaultBadgeFor,
	fuzzyScore,
	isAntigravityProvider,
	isModelFavorited,
	isModelHidden,
	readCatalogPicker,
	sortModelsByOrder,
	toggleFavorite,
	type AccountBadgeColor,
	type AccountProviderKind,
	type ModelCatalogEntry,
	type ModelPickerApiResponse,
	type ProviderAccountStatus,
} from "@/src/core";
import { refreshRemoteModelCatalog, useModelCatalog } from "@/components/model-catalog";
import { badgeColorClass, ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import {
	runModelPickerAccountAction,
	saveModelPickerPreferences,
	useModelPickerAdmin,
} from "@/components/use-model-picker-config";
import { SettingsGroup, Toggle } from "./controls";

function AccentColorPicker({
	value,
	onChange,
	disabled,
	testidPrefix,
}: {
	value: AccountBadgeColor;
	onChange: (color: AccountBadgeColor) => void;
	disabled?: boolean;
	testidPrefix: string;
}) {
	return (
		<div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Accent color">
			{ACCOUNT_BADGE_COLORS.map((color) => (
				<button
					key={color}
					type="button"
					role="radio"
					aria-checked={value === color}
					aria-label={color}
					data-testid={`${testidPrefix}-color-${color}`}
					disabled={disabled}
					onClick={() => onChange(color)}
					className={`size-5 rounded-full transition-transform ${badgeColorClass(color)} ${
						value === color ? "scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-card" : "opacity-75 hover:opacity-100"
					}`}
				/>
			))}
		</div>
	);
}

function reorderList<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
	if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= items.length || toIndex >= items.length) {
		return [...items];
	}
	const copy = [...items];
	const [moved] = copy.splice(fromIndex, 1);
	copy.splice(toIndex, 0, moved!);
	return copy;
}

export function ModelPickerSettingsSection() {
	const { data: admin, refresh: refreshAdmin } = useModelPickerAdmin();
	if (!admin) return null;
	return <ModelPickerSettingsSectionBody admin={admin} refreshAdmin={refreshAdmin} />;
}

function ModelPickerSettingsSectionBody({
	admin,
	refreshAdmin,
}: {
	admin: ModelPickerApiResponse;
	refreshAdmin: () => void;
}) {
	const { catalog, refresh: refreshCatalog } = useModelCatalog();
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	// Add-account form state
	const [adding, setAdding] = useState(false);
	const [newProvider, setNewProvider] = useState<AccountProviderKind>(CLAUDE_CODE_PROVIDER);
	const [newName, setNewName] = useState("");
	const [newColor, setNewColor] = useState<AccountBadgeColor>("purple");
	const [newFolder, setNewFolder] = useState("");

	// Inline account edit state (keyed by `${provider}:${id}`)
	const [editingKey, setEditingKey] = useState<string | null>(null);
	const [editName, setEditName] = useState("");
	const [editColor, setEditColor] = useState<AccountBadgeColor>("purple");
	const [editFolder, setEditFolder] = useState("");
	const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

	// Expanded provider model-visibility drawers
	const [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({});
	const [providerQueries, setProviderQueries] = useState<Record<string, string>>({});
	const [dragState, setDragState] = useState<{ scope: string; id: string } | null>(null);

	const config = admin.config;
	const antigravityAvailable = admin.antigravityAvailable === true;

	const providerMeta = useMemo(() => readCatalogPicker(catalog)?.providerMeta ?? {}, [catalog]);

	// Active providers with models in the catalog (for visibility + ordering controls).
	const activeProviders = useMemo(() => {
		const byProvider = new Map<string, ModelCatalogEntry[]>();
		for (const m of catalog?.models ?? []) {
			const list = byProvider.get(m.provider);
			if (list) list.push(m);
			else byProvider.set(m.provider, [m]);
		}
		const out: { provider: { id: string; label: string; badge?: string; badgeColor?: string }; models: ModelCatalogEntry[] }[] = [];
		for (const [providerId, models] of byProvider.entries()) {
			const meta = providerMeta[providerId];
			out.push({
				provider: {
					id: providerId,
					label: meta?.label ?? providerId,
					badge: meta?.badge,
					badgeColor: meta?.badgeColor,
				},
				models,
			});
		}
		return out.sort((a, b) => a.provider.label.localeCompare(b.provider.label));
	}, [catalog?.models, providerMeta]);

	// Unified list of customizable accounts: built-in defaults (for active providers) + ChatGPT accounts + added instances.
	const unifiedAccounts = useMemo(() => {
		const stored = admin?.accounts ?? [];
		const byKey = new Map<string, ProviderAccountStatus>(stored.map((a) => [`${a.provider}:${a.id}`, a]));
		const items: ProviderAccountStatus[] = [];

		// Include customizable default entries for Claude Code & Antigravity when present in catalog.
		for (const p of catalog?.providers ?? []) {
			const meta = providerMeta[p.id];
			if (p.id === CLAUDE_CODE_PROVIDER && p.keyPresent) {
				const existing = byKey.get(`${CLAUDE_CODE_PROVIDER}:${DEFAULT_ACCOUNT_ID}`);
				items.push(
					existing ?? {
						id: DEFAULT_ACCOUNT_ID,
						provider: CLAUDE_CODE_PROVIDER,
						providerId: CLAUDE_CODE_PROVIDER,
						name: meta?.label ?? "Claude Code",
						badge: meta?.badge ?? badgeLetterFromName(meta?.label ?? "Claude Code"),
						accentColor: (meta?.badgeColor as AccountBadgeColor) ?? "orange",
						enabled: true,
						isDefault: true,
						settings: {},
					},
				);
			}
			if (p.id === ANTIGRAVITY_PROVIDER && p.keyPresent) {
				const existing = byKey.get(`${ANTIGRAVITY_PROVIDER}:${DEFAULT_ACCOUNT_ID}`);
				items.push(
					existing ?? {
						id: DEFAULT_ACCOUNT_ID,
						provider: ANTIGRAVITY_PROVIDER,
						providerId: ANTIGRAVITY_PROVIDER,
						name: meta?.label ?? "Antigravity",
						badge: meta?.badge ?? badgeLetterFromName(meta?.label ?? "Antigravity"),
						accentColor: (meta?.badgeColor as AccountBadgeColor) ?? "purple",
						enabled: true,
						isDefault: true,
						settings: {},
					},
				);
			}
			if ((p.id === CHATGPT_PROVIDER || meta?.baseProvider === CHATGPT_PROVIDER) && p.keyPresent) {
				const accId = meta?.accountId ?? DEFAULT_ACCOUNT_ID;
				const existing = byKey.get(`${CHATGPT_PROVIDER}:${accId}`);
				const fallback = defaultBadgeFor(meta?.label ?? "ChatGPT", items.length);
				items.push(
					existing ?? {
						id: accId,
						provider: CHATGPT_PROVIDER,
						providerId: p.id,
						name: meta?.label ?? "ChatGPT",
						badge: meta?.badge ?? fallback.badge,
						accentColor: (meta?.badgeColor as AccountBadgeColor) ?? fallback.color,
						enabled: true,
						isDefault: true,
						settings: meta?.accountId ? { registrationId: meta.accountId } : {},
					},
				);
			}
		}

		// Append all user-added non-default accounts (Claude Code & Antigravity).
		for (const acc of stored) {
			if (acc.isDefault || acc.provider === CHATGPT_PROVIDER) continue;
			items.push(acc);
		}
		return items;
	}, [admin?.accounts, catalog?.providers, providerMeta]);

	async function runAction(key: string, fn: () => Promise<unknown>) {
		setBusyKey(key);
		setError(null);
		try {
			await fn();
			refreshCatalog();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save change.");
		} finally {
			setBusyKey(null);
		}
	}

	async function submitNewAccount(e: React.FormEvent) {
		e.preventDefault();
		const trimmed = newName.trim();
		if (!trimmed) return;
		const settings =
			newProvider === CLAUDE_CODE_PROVIDER
				? newFolder.trim()
					? { configDir: newFolder.trim() }
					: {}
				: newProvider === ANTIGRAVITY_PROVIDER
					? newFolder.trim()
						? { appDataDir: newFolder.trim() }
						: {}
					: {};
		await runAction("add-account", async () => {
			await runModelPickerAccountAction({
				action: "addAccount",
				provider: newProvider,
				name: trimmed,
				accentColor: newColor,
				settings,
			});
			setAdding(false);
			setNewName("");
			setNewFolder("");
		});
	}

	function beginEdit(account: ProviderAccountStatus) {
		const key = `${account.provider}:${account.id}`;
		setEditingKey(key);
		setEditName(account.name);
		setEditColor(account.accentColor);
		setEditFolder(
			account.provider === CLAUDE_CODE_PROVIDER
				? account.settings.configDir ?? ""
				: account.provider === ANTIGRAVITY_PROVIDER
					? account.settings.appDataDir ?? ""
					: "",
		);
		setConfirmDeleteKey(null);
	}

	async function saveEdit(account: ProviderAccountStatus) {
		const trimmed = editName.trim();
		if (!trimmed) return;
		const key = `${account.provider}:${account.id}`;
		const settings =
			!account.isDefault && account.provider === CLAUDE_CODE_PROVIDER && editFolder.trim()
				? { configDir: editFolder.trim() }
				: !account.isDefault && account.provider === ANTIGRAVITY_PROVIDER && editFolder.trim()
					? { appDataDir: editFolder.trim() }
					: undefined;
		await runAction(`edit:${key}`, async () => {
			await runModelPickerAccountAction({
				action: "updateAccount",
				provider: account.provider,
				id: account.id,
				name: trimmed,
				accentColor: editColor,
				...(settings ? { settings } : {}),
			});
			setEditingKey(null);
		});
	}

	// Visibility helpers (denylist: hiddenModels)
	const hiddenModels = config?.hiddenModels ?? {};
	const modelOrder = config?.modelOrder ?? {};
	const favorites = config?.favorites ?? [];

	async function setModelVisible(providerId: string, modelId: string, visible: boolean) {
		const currentHidden = new Set(hiddenModels[providerId] ?? []);
		if (visible) currentHidden.delete(modelId);
		else currentHidden.add(modelId);
		const nextHidden = { ...hiddenModels };
		if (currentHidden.size === 0) delete nextHidden[providerId];
		else nextHidden[providerId] = [...currentHidden];
		await runAction(`vis:${providerId}:${modelId}`, () => saveModelPickerPreferences({ hiddenModels: nextHidden }));
	}

	async function setAllVisible(providerId: string, models: readonly ModelCatalogEntry[], allShown: boolean) {
		const nextHidden = { ...hiddenModels };
		if (allShown) {
			delete nextHidden[providerId];
		} else {
			nextHidden[providerId] = models.map((m) => m.id);
		}
		await runAction(`vis-all:${providerId}`, () => saveModelPickerPreferences({ hiddenModels: nextHidden }));
	}

	async function commitModelOrder(providerId: string, orderedIds: string[] | null) {
		const nextOrder = { ...modelOrder };
		if (!orderedIds || orderedIds.length === 0) delete nextOrder[providerId];
		else nextOrder[providerId] = orderedIds;
		await runAction(`order:${providerId}`, () => saveModelPickerPreferences({ modelOrder: nextOrder }));
	}

	async function handleToggleFavorite(providerId: string, modelId: string) {
		const next = toggleFavorite(favorites, providerId, modelId);
		await runAction(`fav:${providerId}:${modelId}`, () => saveModelPickerPreferences({ favorites: next }));
	}

	async function reorderFavorites(fromIdx: number, toIdx: number) {
		const next = reorderList(favorites, fromIdx, toIdx);
		await runAction("fav-order", () => saveModelPickerPreferences({ favorites: next }));
	}

	async function refreshProviderModels(providerId: string) {
		await runAction(`refresh:${providerId}`, async () => {
			if (isAntigravityProvider(providerId) && providerId.includes("@")) {
				const id = providerId.slice(providerId.indexOf("@") + 1);
				await runModelPickerAccountAction({ action: "checkAntigravityAccount", id });
			} else {
				await refreshRemoteModelCatalog();
				refreshAdmin();
			}
		});
	}

	const favoriteCatalogEntries = useMemo(() => {
		const byKey = new Map((catalog?.models ?? []).map((m) => [`${m.provider}:${m.id}`, m]));
		return favorites.map((fav) => ({
			fav,
			model: byKey.get(`${fav.provider}:${fav.id}`),
			provider: providerMeta[fav.provider],
		}));
	}, [favorites, catalog?.models, providerMeta]);

	return (
		<>
			{/* Unified Accounts & Instances */}
			<SettingsGroup label="Accounts" testid="fork-provider-accounts">
				<p className="text-xs leading-relaxed text-muted-foreground">
					Add multiple accounts from the same provider and customize each account’s name and accent color to tell them apart in the model picker.
				</p>
				{error && (
					<p role="alert" data-testid="model-picker-settings-error" className="text-xs text-error">
						{error}
					</p>
				)}

				{unifiedAccounts.length > 0 && (
					<div className="flex flex-col divide-y divide-border/50" data-testid="provider-accounts-list">
						{unifiedAccounts.map((account) => {
							const key = `${account.provider}:${account.id}`;
							const isEditing = editingKey === key;
							const isConfirmingDelete = confirmDeleteKey === key;
							const busy = busyKey !== null;
							return (
								<div key={key} data-testid={`account-row-${account.providerId}`} className="py-2">
									{isEditing ? (
										<div className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/20 p-2.5">
											<div className="flex items-center gap-2">
												<ProviderIcon
													provider={account.providerId}
													badge={badgeLetterFromName(editName || account.name)}
													badgeColor={editColor}
													size="md"
												/>
												<input
													type="text"
													value={editName}
													onChange={(e) => setEditName(e.target.value)}
													placeholder="Account name"
													aria-label="Account name"
													data-testid={`account-edit-name-${account.providerId}`}
													className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-muted-foreground/60"
												/>
											</div>
											<div className="flex items-center justify-between gap-2">
												<span className="text-[11px] text-muted-foreground">Accent color</span>
												<AccentColorPicker
													value={editColor}
													onChange={setEditColor}
													disabled={busy}
													testidPrefix={`account-edit-${account.providerId}`}
												/>
											</div>
											{!account.isDefault && account.provider === CLAUDE_CODE_PROVIDER && (
												<input
													type="text"
													value={editFolder}
													onChange={(e) => setEditFolder(e.target.value)}
													placeholder="CLAUDE_CONFIG_DIR path (e.g. ~/.claude-gmail)"
													aria-label="Claude Code config directory"
													className="h-7 w-full rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground outline-none focus:border-muted-foreground/60"
												/>
											)}
											{!account.isDefault && account.provider === ANTIGRAVITY_PROVIDER && (
												<input
													type="text"
													value={editFolder}
													onChange={(e) => setEditFolder(e.target.value)}
													placeholder="Antigravity --app-data-dir path"
													aria-label="Antigravity app data directory"
													className="h-7 w-full rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground outline-none focus:border-muted-foreground/60"
												/>
											)}
											<div className="flex items-center justify-end gap-2">
												<Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setEditingKey(null)}>
													Cancel
												</Button>
												<Button
													type="button"
													size="xs"
													variant="outline"
													data-testid={`account-edit-save-${account.providerId}`}
													disabled={busy || !editName.trim()}
													onClick={() => void saveEdit(account)}
												>
													Save
												</Button>
											</div>
										</div>
									) : (
										<div className="flex flex-wrap items-center justify-between gap-2">
											<div className="flex min-w-0 items-center gap-2.5">
												<ProviderIcon
													provider={account.providerId}
													badge={account.badge}
													badgeColor={account.accentColor}
													size="md"
												/>
												<div className="min-w-0">
													<div className="flex items-center gap-2">
														<span className="truncate font-prose text-(length:--lh-prose-size) text-foreground">
															{account.name}
														</span>
														<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
															{account.provider === CLAUDE_CODE_PROVIDER
																? "Claude Code"
																: account.provider === ANTIGRAVITY_PROVIDER
																	? "Antigravity"
																	: "ChatGPT"}
														</span>
													</div>
													{!account.isDefault && account.provider === CLAUDE_CODE_PROVIDER && account.settings.configDir && (
														<div className="truncate font-mono text-[11px] text-muted-foreground">
															{account.settings.configDir}
															{account.dirExists === false ? " · folder not found yet" : ""}
														</div>
													)}
													{!account.isDefault && account.provider === ANTIGRAVITY_PROVIDER && (
														<div className="text-[11px] text-muted-foreground">
															{account.signingIn
																? "Signing in… finish in the browser window Antigravity opened."
																: account.problem
																	? account.problem
																	: account.settings.checkedAt
																		? `Connected · ${account.models ?? 0} model${account.models === 1 ? "" : "s"}${account.settings.agentVersion ? ` · agy ${account.settings.agentVersion}` : ""}`
																		: account.installed
																			? "Not checked yet"
																			: "agy not installed"}
														</div>
													)}
												</div>
											</div>

											<div className="flex flex-wrap items-center gap-1.5">
												{!account.isDefault && account.provider === ANTIGRAVITY_PROVIDER && account.enabled && (
													<>
														<Button
															type="button"
															size="xs"
															variant="outline"
															data-testid={`account-check-${account.providerId}`}
															disabled={busy || !account.installed}
															onClick={() =>
																void runAction(`check:${account.id}`, () =>
																	runModelPickerAccountAction({
																		action: "checkAntigravityAccount",
																		id: account.id,
																	}),
																)
															}
														>
															{busyKey === `check:${account.id}` ? "Checking…" : "Check"}
														</Button>
														<Button
															type="button"
															size="xs"
															variant="ghost"
															data-testid={`account-signin-${account.providerId}`}
															disabled={busy || account.signingIn || !account.installed}
															onClick={() =>
																void runAction(`signin:${account.id}`, () =>
																	runModelPickerAccountAction({
																		action: "signInAntigravityAccount",
																		id: account.id,
																	}),
																)
															}
														>
															Sign in
														</Button>
													</>
												)}
												{!account.isDefault && (
													<Toggle
														label={`Enable ${account.name}`}
														checked={account.enabled}
														disabled={busy}
														onChange={(enabled) =>
															void runAction(`toggle:${key}`, () =>
																runModelPickerAccountAction({
																	action: "updateAccount",
																	provider: account.provider,
																	id: account.id,
																	enabled,
																}),
															)
														}
													/>
												)}
												<Button
													type="button"
													size="xs"
													variant="ghost"
													data-testid={`account-edit-${account.providerId}`}
													disabled={busy}
													onClick={() => beginEdit(account)}
												>
													Edit
												</Button>
												{!account.isDefault && (
													<Button
														type="button"
														size="xs"
														variant="ghost"
														data-testid={`account-delete-${account.providerId}`}
														disabled={busy}
														className={isConfirmingDelete ? "text-error hover:text-error" : "text-muted-foreground hover:text-error"}
														onClick={() => {
															if (!isConfirmingDelete) {
																setConfirmDeleteKey(key);
																return;
															}
															setConfirmDeleteKey(null);
															void runAction(`delete:${key}`, () =>
																runModelPickerAccountAction({
																	action: "deleteAccount",
																	provider: account.provider,
																	id: account.id,
																}),
															);
														}}
													>
														{isConfirmingDelete ? "Confirm remove" : "Remove"}
													</Button>
												)}
											</div>
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}

				{adding ? (
					<form
						onSubmit={(e) => void submitNewAccount(e)}
						data-testid="add-account-form"
						className="mt-2 flex flex-col gap-2.5 rounded-md border border-border bg-muted/20 p-3 text-xs"
					>
						<div className="flex flex-wrap items-center gap-2">
							<select
								aria-label="Provider type"
								data-testid="add-account-provider"
								value={newProvider}
								onChange={(e) => setNewProvider(e.target.value as AccountProviderKind)}
								className="h-7 rounded-sm border border-border bg-background px-2 text-xs text-foreground outline-none"
							>
								<option value={CLAUDE_CODE_PROVIDER}>Claude Code</option>
								{antigravityAvailable && <option value={ANTIGRAVITY_PROVIDER}>Antigravity</option>}
								<option value={CHATGPT_PROVIDER}>ChatGPT</option>
							</select>
							<ProviderIcon
								provider={newProvider}
								badge={badgeLetterFromName(newName || "A")}
								badgeColor={newColor}
								size="md"
							/>
							<input
								type="text"
								value={newName}
								onChange={(e) => setNewName(e.target.value)}
								placeholder="Display name (e.g. Work, Personal, Gmail)"
								aria-label="Account display name"
								data-testid="add-account-name"
								autoFocus
								className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/60"
							/>
						</div>

						{newProvider === CHATGPT_PROVIDER ? (
							<p className="text-[11px] leading-relaxed text-muted-foreground">
								Sign in additional ChatGPT accounts under <strong>Subscriptions → ChatGPT → Manage… → Add accounts</strong>. Every connected ChatGPT account appears automatically above, where you can set its display name and accent color.
							</p>
						) : (
							<>
								<div className="flex items-center justify-between gap-2">
									<span className="text-[11px] text-muted-foreground">Accent color (badge derives from name)</span>
									<AccentColorPicker
										value={newColor}
										onChange={setNewColor}
										disabled={busyKey !== null}
										testidPrefix="add-account"
									/>
								</div>
								<div className="flex flex-col gap-1">
									<input
										type="text"
										value={newFolder}
										onChange={(e) => setNewFolder(e.target.value)}
										placeholder={
											newProvider === CLAUDE_CODE_PROVIDER
												? "Config folder (optional, e.g. ~/.claude-gmail — blank creates a new isolated folder)"
												: "App data folder (optional — blank creates an isolated agy folder)"
										}
										aria-label="Account data folder"
										data-testid="add-account-folder"
										className="h-7 w-full rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/60"
									/>
									<p className="text-[11px] text-muted-foreground">
										{newProvider === CLAUDE_CODE_PROVIDER
											? "Keeps .claude.json and .claude separate via CLAUDE_CONFIG_DIR. Authenticate new folders in your terminal with CLAUDE_CONFIG_DIR=<folder> claude."
											: "Runs agy acp with an isolated --app-data-dir. After adding, click Sign in and Check."}
									</p>
								</div>
							</>
						)}

						<div className="flex items-center justify-end gap-2">
							<Button type="button" size="xs" variant="ghost" onClick={() => setAdding(false)}>
								Cancel
							</Button>
							{newProvider !== CHATGPT_PROVIDER && (
								<Button
									type="submit"
									size="xs"
									variant="outline"
									data-testid="add-account-submit"
									disabled={busyKey !== null || !newName.trim()}
								>
									{busyKey === "add-account" ? "Adding…" : "Add account"}
								</Button>
							)}
						</div>
					</form>
				) : (
					<div>
						<Button
							type="button"
							size="xs"
							variant="outline"
							data-testid="add-account-open"
							onClick={() => {
								setAdding(true);
								setError(null);
							}}
							className="gap-1"
						>
							<PlusIcon className="size-3.5" />
							Add account
						</Button>
					</div>
				)}
			</SettingsGroup>

			{/* Model Picker Visibility, Order & Favorites */}
			<SettingsGroup label="Model picker" testid="fork-model-picker-visibility">
				<p className="text-xs leading-relaxed text-muted-foreground">
					Choose which models appear in the chat picker, drag to reorder them, and pin favorites for quick switching. Newly released models appear automatically unless hidden.
				</p>

				{/* Favorites ordering */}
				{favoriteCatalogEntries.length > 0 && (
					<div className="rounded-md border border-border/70 p-2.5" data-testid="settings-favorites-list">
						<div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
							<span>Favorites ({favoriteCatalogEntries.length})</span>
							<span>Drag or use arrows to reorder ⌘1–⌘9</span>
						</div>
						<ul className="flex flex-col gap-1">
							{favoriteCatalogEntries.map(({ fav, model, provider }, idx) => {
								const favKey = `${fav.provider}:${fav.id}`;
								return (
									<li
										key={favKey}
										draggable
										onDragStart={() => setDragState({ scope: "favorites", id: favKey })}
										onDragOver={(e) => {
											if (dragState?.scope === "favorites") e.preventDefault();
										}}
										onDrop={() => {
											if (dragState?.scope !== "favorites") return;
											const from = favorites.findIndex((f) => `${f.provider}:${f.id}` === dragState.id);
											setDragState(null);
											if (from >= 0 && from !== idx) void reorderFavorites(from, idx);
										}}
										className="flex items-center gap-2 rounded-sm px-1.5 py-1 text-xs hover:bg-muted/50"
									>
										<GripVerticalIcon className="size-3.5 shrink-0 cursor-grab text-muted-foreground/70" aria-hidden="true" />
										<ProviderIcon
											provider={fav.provider}
											badge={provider?.badge}
											badgeColor={provider?.badgeColor}
											size="sm"
										/>
										<span className="min-w-0 flex-1 truncate text-foreground">
											{model?.name ?? fav.id}
										</span>
										{idx < 9 && (
											<kbd className="rounded border border-border/70 bg-muted/50 px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
												⌘{idx + 1}
											</kbd>
										)}
										<button
											type="button"
											aria-label="Move favorite up"
											disabled={idx === 0 || busyKey !== null}
											onClick={() => void reorderFavorites(idx, idx - 1)}
											className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
										>
											<ArrowUpIcon className="size-3" />
										</button>
										<button
											type="button"
											aria-label="Move favorite down"
											disabled={idx === favoriteCatalogEntries.length - 1 || busyKey !== null}
											onClick={() => void reorderFavorites(idx, idx + 1)}
											className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
										>
											<ArrowDownIcon className="size-3" />
										</button>
										<button
											type="button"
											aria-label="Remove from favorites"
											onClick={() => void handleToggleFavorite(fav.provider, fav.id)}
											className="rounded p-0.5 text-amber-400 hover:bg-muted"
										>
											<StarIcon className="size-3.5 fill-current" />
										</button>
									</li>
								);
							})}
						</ul>
					</div>
				)}

				{activeProviders.length === 0 ? (
					<p className="text-xs text-muted-foreground">Connect a provider above to manage its models.</p>
				) : (
					<div className="flex flex-col gap-2" data-testid="provider-visibility-list">
						{activeProviders.map(({ provider, models }) => {
							const expanded = Boolean(expandedProviders[provider.id]);
							const ordered = sortModelsByOrder(models, modelOrder[provider.id]);
							const visibleCount = ordered.filter((m) => !isModelHidden({ hiddenModels }, provider.id, m.id)).length;
							const allVisible = visibleCount === ordered.length;
							const q = (providerQueries[provider.id] ?? "").trim();
							const filtered = q
								? ordered.filter((m) => fuzzyScore(q, m.name, m.id) !== null)
								: ordered;
							const safeProviderTestId = provider.id.replace(/[^a-z0-9-]/gi, "_");
							return (
								<div
									key={provider.id}
									data-testid={`visibility-provider-${safeProviderTestId}`}
									className="rounded-md border border-border/70"
								>
									<div className="flex items-center justify-between gap-2 px-2.5 py-2">
										<button
											type="button"
											aria-expanded={expanded}
											data-testid={`visibility-toggle-${safeProviderTestId}`}
											onClick={() =>
												setExpandedProviders((prev) => ({ ...prev, [provider.id]: !prev[provider.id] }))
											}
											className="flex min-w-0 flex-1 items-center gap-2 text-left"
										>
											{expanded ? (
												<ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
											) : (
												<ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
											)}
											<ProviderIcon
												provider={provider.id}
												badge={provider.badge}
												badgeColor={provider.badgeColor}
												size="sm"
											/>
											<span className="truncate font-prose text-(length:--lh-prose-size) text-foreground">
												{provider.label ?? provider.id}
											</span>
											<span className="shrink-0 text-[11px] text-muted-foreground">
												{visibleCount}/{ordered.length} shown
											</span>
										</button>
										<button
											type="button"
											title="Refresh models"
											aria-label={`Refresh ${provider.label ?? provider.id} models`}
											data-testid={`visibility-refresh-${safeProviderTestId}`}
											disabled={busyKey !== null}
											onClick={() => void refreshProviderModels(provider.id)}
											className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
										>
											<RefreshCwIcon className={`size-3.5 ${busyKey === `refresh:${provider.id}` ? "animate-spin" : ""}`} />
										</button>
									</div>

									{expanded && (
										<div className="border-t border-border/60 p-2.5 text-xs">
											<div className="mb-2 flex flex-wrap items-center gap-2">
												<div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm border border-border bg-background px-2 py-1">
													<SearchIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
													<input
														type="text"
														value={providerQueries[provider.id] ?? ""}
														onChange={(e) =>
															setProviderQueries((prev) => ({
																...prev,
																[provider.id]: e.target.value,
															}))
														}
														placeholder="Search models…"
														data-testid={`visibility-search-${safeProviderTestId}`}
														className="w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
													/>
												</div>
												<label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-foreground">
													<input
														type="checkbox"
														checked={allVisible}
														data-testid={`visibility-all-${safeProviderTestId}`}
														disabled={busyKey !== null}
														onChange={() => void setAllVisible(provider.id, ordered, !allVisible)}
													/>
													All
												</label>
												{modelOrder[provider.id]?.length ? (
													<button
														type="button"
														disabled={busyKey !== null}
														onClick={() => void commitModelOrder(provider.id, null)}
														className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
													>
														Reset order
													</button>
												) : null}
											</div>

											<ul className="flex max-h-60 flex-col gap-0.5 overflow-y-auto pr-1">
												{filtered.map((m, idx) => {
													const visible = !isModelHidden({ hiddenModels }, provider.id, m.id);
													const fav = isModelFavorited({ favorites }, provider.id, m.id);
													const canReorder = !q;
													const safeModelId = m.id.replace(/[^a-z0-9-]/gi, "_");
													return (
														<li
															key={m.id}
															draggable={canReorder}
															onDragStart={() => {
																if (canReorder) setDragState({ scope: provider.id, id: m.id });
															}}
															onDragOver={(e) => {
																if (canReorder && dragState?.scope === provider.id) e.preventDefault();
															}}
															onDrop={() => {
																if (!canReorder || dragState?.scope !== provider.id) return;
																const ids = ordered.map((x) => x.id);
																const from = ids.indexOf(dragState.id);
																const to = ids.indexOf(m.id);
																setDragState(null);
																if (from >= 0 && to >= 0 && from !== to) {
																	void commitModelOrder(provider.id, reorderList(ids, from, to));
																}
															}}
															className="flex items-center gap-2 rounded-sm px-1.5 py-1 hover:bg-muted/50"
														>
															{canReorder && (
																<GripVerticalIcon
																	className="size-3.5 shrink-0 cursor-grab text-muted-foreground/60"
																	aria-hidden="true"
																/>
															)}
															<input
																type="checkbox"
																checked={visible}
																aria-label={`Show ${m.name}`}
																data-testid={`visibility-check-${safeProviderTestId}-${safeModelId}`}
																disabled={busyKey !== null}
																onChange={() => void setModelVisible(provider.id, m.id, !visible)}
															/>
															<span
																className={`min-w-0 flex-1 truncate ${visible ? "text-foreground" : "text-muted-foreground line-through"}`}
																title={m.id}
															>
																{m.name}
															</span>
															{canReorder && (
																<div className="flex shrink-0 items-center">
																	<button
																		type="button"
																		aria-label={`Move ${m.name} up`}
																		data-testid={`visibility-up-${safeProviderTestId}-${safeModelId}`}
																		disabled={idx === 0 || busyKey !== null}
																		onClick={() =>
																			void commitModelOrder(
																				provider.id,
																				reorderList(
																					ordered.map((x) => x.id),
																					idx,
																					idx - 1,
																				),
																			)
																		}
																		className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
																	>
																		<ArrowUpIcon className="size-3" />
																	</button>
																	<button
																		type="button"
																		aria-label={`Move ${m.name} down`}
																		data-testid={`visibility-down-${safeProviderTestId}-${safeModelId}`}
																		disabled={idx === ordered.length - 1 || busyKey !== null}
																		onClick={() =>
																			void commitModelOrder(
																				provider.id,
																				reorderList(
																					ordered.map((x) => x.id),
																					idx,
																					idx + 1,
																				),
																			)
																		}
																		className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
																	>
																		<ArrowDownIcon className="size-3" />
																	</button>
																</div>
															)}
															<button
																type="button"
																aria-label={fav ? "Remove from favorites" : "Add to favorites"}
																data-testid={`visibility-star-${safeProviderTestId}-${safeModelId}`}
																disabled={busyKey !== null}
																onClick={() => void handleToggleFavorite(provider.id, m.id)}
																className={`rounded p-0.5 hover:bg-muted ${fav ? "text-amber-400" : "text-muted-foreground/70 hover:text-foreground"}`}
															>
																<StarIcon className={`size-3.5 ${fav ? "fill-current" : ""}`} />
															</button>
														</li>
													);
												})}
											</ul>
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</SettingsGroup>
		</>
	);
}
