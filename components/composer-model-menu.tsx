"use client";

import { Check, Plus, Search, Star } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	AUTH_PROVIDER_KEYS,
	CLAUDE_CODE_PROVIDER,
	CUSTOM_PROVIDER,
	fuzzyScore,
	subscriptionLabel,
	type ModelCatalogEntry,
} from "@/src/core";
import { defaultOrderLevel, THINKING_LABEL } from "@/components/thinking-default";
import { formatTokens } from "@/components/usage-format";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";

const FAVORITES = "lh:favorite-models";
const providers = new Map([...AUTH_PROVIDER_KEYS, CUSTOM_PROVIDER].map((p) => [p.id, p.label]));

export function providerLabel(provider: string) {
	if (provider === CLAUDE_CODE_PROVIDER) return "Claude Code";
	return providers.get(provider) ?? subscriptionLabel(provider + ":") ?? provider;
}

export function ProviderIcon({ provider }: { provider: string }) {
	return <span aria-hidden data-provider-icon={provider} className="lh-provider-icon size-4" />;
}

function modelKey(m: ModelCatalogEntry) {
	return `${m.provider}:${m.id}`;
}

function readFavorites(): Set<string> {
	try {
		const value = JSON.parse(localStorage.getItem(FAVORITES) ?? "[]");
		if (Array.isArray(value)) return new Set(value.filter((key) => typeof key === "string"));
	} catch {
		/* Storage may be disabled in an embedded webview. */
	}
	return new Set();
}

function modelDetails(m: ModelCatalogEntry) {
	const price =
		m.provider === CLAUDE_CODE_PROVIDER
			? "CLI billing"
			: subscriptionLabel(modelKey(m))
				? "Subscription"
				: m.cost
					? `$${m.cost.input} in / $${m.cost.output} out per 1M tokens`
					: "Price unavailable";
	return [providerLabel(m.provider), m.id, m.contextWindow && `${formatTokens(m.contextWindow)} context`, price]
		.filter(Boolean)
		.join(" · ");
}

interface Props {
	models?: ModelCatalogEntry[];
	selected?: ModelCatalogEntry;
	level?: ThinkingLevel;
	session: boolean;
	unavailable: boolean;
	saving: boolean;
	error: string | null;
	failed: boolean;
	onSetup: () => void;
	onRetry: () => void;
	onModel: (model: ModelCatalogEntry) => Promise<boolean>;
	onEffort: (level: ThinkingLevel) => void;
}

const railButton =
	"flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground";
const row =
	"flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-foreground/5 focus-visible:bg-foreground/10";

export function ComposerModelMenu({
	models,
	selected,
	level,
	session,
	unavailable,
	saving,
	error,
	failed,
	onModel,
	onEffort,
	onSetup,
	onRetry,
}: Props) {
	const search = useRef<HTMLInputElement>(null);
	const rail = useRef<HTMLDivElement>(null);
	const effort = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const listId = useId();
	const [favorites, setFavorites] = useState(readFavorites);
	const [query, setQuery] = useState("");
	const [cursor, setCursor] = useState<string>();
	const [filter, setFilter] = useState<string | null>(() =>
		selected && favorites.has(modelKey(selected)) ? null : (selected?.provider ?? ""),
	);
	const providerIds = useMemo(() => [...new Set(models?.map((m) => m.provider))], [models]);
	const active = filter === null || providerIds.includes(filter) ? filter : (selected?.provider ?? providerIds[0]);
	const searching = Boolean(query.trim());
	const results = useMemo(() => {
		const entries = models ?? [];
		if (!query.trim()) return entries.filter((m) => (active === null ? favorites.has(modelKey(m)) : m.provider === active));
		return entries
			.map((m) => ({ m, score: fuzzyScore(query, m.id, m.name, m.provider, providerLabel(m.provider)) }))
			.filter((match) => match.score !== null)
			.sort((a, b) => b.score! - a.score!)
			.map((match) => match.m);
	}, [models, active, favorites, query]);
	const selectedKey = selected && modelKey(selected);
	const index = Math.max(
		0,
		results.findIndex((m) => modelKey(m) === (cursor ?? (searching ? undefined : selectedKey))),
	);
	const current = results[index];
	const levels = selected?.supportedLevels ?? [];
	const defaultLevel = defaultOrderLevel(levels);

	useEffect(() => {
		list.current?.children[index]?.scrollIntoView({ block: "nearest" });
	}, [index, results]);

	useEffect(() => {
		rail.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
	}, [active]);

	useEffect(() => {
		// In the stacked layout high effort levels may start below the fold.
		effort.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest" });
	}, [selectedKey, level]);

	function toggleFavorite(model: ModelCatalogEntry) {
		const key = modelKey(model);
		const next = new Set(favorites);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		setFavorites(next);
		try {
			localStorage.setItem(FAVORITES, JSON.stringify([...next]));
		} catch {
			/* Keep in memory. */
		}
	}

	function focusEffort() {
		const target = effort.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? effort.current?.querySelector("button");
		target?.focus();
	}

	// Focus only after React renders the confirmed selection and any level
	// clamping. The first animation frame can precede that commit.
	const focusAfterSave = useRef<string | null>(null);
	useEffect(() => {
		if (selectedKey && focusAfterSave.current === selectedKey) {
			focusAfterSave.current = null;
			focusEffort();
		}
	}, [selectedKey]);

	async function pick(model: ModelCatalogEntry) {
		if (saving) return;
		const key = modelKey(model);
		setCursor(key);
		if (key === selectedKey) return focusEffort();
		focusAfterSave.current = key;
		if (!(await onModel(model))) focusAfterSave.current = null;
	}

	function searchKey(event: KeyboardEvent<HTMLInputElement>) {
		if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
		const { key, currentTarget: field } = event;
		if (key === "Tab" && current) {
			list.current?.children[index]?.querySelector<HTMLButtonElement>("button[aria-pressed]")?.focus();
		} else if (key === "ArrowUp" || key === "ArrowDown") {
			const next = results[Math.max(0, Math.min(results.length - 1, index + (key === "ArrowUp" ? -1 : 1)))];
			if (next) setCursor(modelKey(next));
		} else if (key === "Enter" && current) {
			void pick(current);
		} else if (key === "ArrowRight" && field.selectionStart === query.length) {
			if (current) void pick(current);
			else focusEffort();
		} else if (key === "ArrowLeft" && field.selectionEnd === 0) {
			(rail.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? rail.current?.querySelector("button"))?.focus();
		} else return;
		event.preventDefault();
		event.stopPropagation();
	}

	function columnKey(event: KeyboardEvent<HTMLDivElement>) {
		if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
		const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
		const i = buttons.findIndex((button) => button === event.target);
		const key = event.key;
		if (key === (event.currentTarget === rail.current ? "ArrowRight" : "ArrowLeft")) search.current?.focus();
		else if (key === "ArrowUp" || key === "ArrowDown")
			buttons[Math.max(0, Math.min(buttons.length - 1, i + (key === "ArrowUp" ? -1 : 1)))]?.focus();
		else if (key === "Home" || key === "End") buttons.at(key === "Home" ? 0 : -1)?.focus();
		else if (key.length === 1 && key.trim()) {
			[...buttons.slice(i + 1), ...buttons.slice(0, i + 1)]
				.find((button) => button.getAttribute("aria-label")?.toLowerCase().startsWith(key.toLowerCase()))
				?.focus();
		} else return;
		event.preventDefault();
		event.stopPropagation();
	}

	return (
		<div role="dialog" aria-label="Model and effort" aria-busy={saving} className="flex min-h-0 flex-col">
			<div className="flex h-86.5 min-h-0 max-sm:h-[52vh] max-sm:flex-col">
				<div className="flex min-h-0 min-w-0 flex-1">
					<div
						ref={rail}
						role="group"
						aria-label="Providers"
						onKeyDown={columnKey}
						className="flex w-11 shrink-0 flex-col gap-1 overflow-y-auto bg-muted/40 p-1 [scrollbar-width:none]"
					>
						{[null, ...providerIds].map((provider) => {
							const label = provider === null ? "Favorites" : providerLabel(provider);
							return (
								<Hint key={provider ?? "favorites"} label={label} side="right">
									<button
										type="button"
										aria-label={label}
										aria-pressed={!searching && active === provider}
										className={cn(
											railButton,
											"relative",
											!searching &&
												active === provider &&
												"after:absolute after:-right-1 after:h-5 after:w-0.5 after:rounded-full after:bg-foreground",
										)}
										onClick={() => {
											setFilter(provider);
											setQuery("");
											setCursor(undefined);
											search.current?.focus();
										}}
									>
										{provider === null ? <Star className="size-4" /> : <ProviderIcon provider={provider} />}
									</button>
								</Hint>
							);
						})}
						<Hint label="Add provider" side="right">
							<button type="button" className={cn(railButton, "mt-auto")} aria-label="Add provider" onClick={onSetup}>
								<Plus className="size-4" />
							</button>
						</Hint>
					</div>
					<div className="flex min-w-0 flex-1 flex-col">
						<label className="mx-3 flex h-11 shrink-0 items-center gap-2 border-b border-border/70 text-muted-foreground">
							<Search className="size-4 shrink-0" />
							<input
								ref={search}
								role="combobox"
								aria-label="Search models"
								aria-autocomplete="list"
								aria-expanded="true"
								aria-controls={listId}
								aria-activedescendant={current ? `${listId}-${index}` : undefined}
								value={query}
								data-testid="model-search"
								onChange={(event) => {
									setQuery(event.target.value);
									setCursor(undefined);
								}}
								onKeyDown={searchKey}
								placeholder="Search models…"
								className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
							/>
						</label>
						<div
							ref={list}
							id={listId}
							role="listbox"
							aria-label="Models"
							data-testid="model-list"
							className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
						>
							{results.map((model, i) => {
								const key = modelKey(model);
								const starred = favorites.has(key);
								const checked = key === selectedKey;
								const label = `${providerLabel(model.provider)} · ${model.name}`;
								return (
									<div
										key={key}
										className={cn("group flex items-center rounded-md hover:bg-foreground/5", index === i && "bg-foreground/8")}
									>
										<button
											type="button"
											role="option"
											aria-selected={checked}
											aria-label={label}
											id={`${listId}-${i}`}
											data-testid={`model-option-${model.id.replace(/[^a-z0-9-]/gi, "_")}`}
											data-provider={model.provider}
											title={modelDetails(model)}
											tabIndex={-1}
											aria-disabled={saving}
											className={cn(row, "flex-1 hover:bg-transparent")}
											onClick={() => void pick(model)}
										>
											<ProviderIcon provider={model.provider} />
											<span className="truncate">{model.name}</span>
											{checked && <Check className="ml-auto size-3.5 shrink-0" />}
										</button>
										<button
											type="button"
											aria-label={`${starred ? "Remove from" : "Add to"} favorites · ${label}`}
											aria-pressed={starred}
											className={cn(
												"flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground",
												!starred && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
											)}
											onKeyDown={(event) => {
												if ((event.key === "Tab" && !event.shiftKey) || event.key === "ArrowLeft") {
													event.preventDefault();
													event.stopPropagation();
													search.current?.focus();
												}
											}}
											onClick={() => {
												toggleFavorite(model);
												search.current?.focus();
											}}
										>
											<Star className={cn("size-3.5", starred && "fill-current text-amber-500")} />
										</button>
									</div>
								);
							})}
							{!results.length && (
								<div className="p-3 text-center text-sm text-muted-foreground">
									{!models
										? failed
											? "Could not load models."
											: "Loading models…"
										: !models.length
											? "Add a provider to choose a model."
											: active === null && !searching
												? "No favorites yet. Star a model to pin it here."
												: "No models found."}
								</div>
							)}
						</div>
					</div>
				</div>
				<div className="flex min-h-0 w-48 flex-col border-l border-border/70 bg-muted/40 max-sm:h-2/5 max-sm:w-full max-sm:border-t max-sm:border-l-0">
					<div className="mx-3 flex h-11 shrink-0 items-center gap-2 border-b border-border/70 text-sm text-muted-foreground">
						<Hint label="Cycle effort" action="cycle-thinking">
							<span>Effort</span>
						</Hint>
						<span className="ml-auto truncate text-xs">{selected?.name}</span>
					</div>
					<div
						ref={effort}
						role="radiogroup"
						aria-label="Effort"
						onKeyDown={columnKey}
						className="min-h-0 overflow-y-auto overscroll-contain p-1.5"
					>
						{levels.map((value) => (
							<button
								key={value}
								type="button"
								role="radio"
								aria-label={value}
								aria-checked={value === level}
								aria-disabled={saving}
								tabIndex={value === level ? 0 : -1}
								data-effort-level={value}
								onClick={() => {
									if (!saving && value !== level) onEffort(value);
								}}
								className={row}
							>
								<span>{THINKING_LABEL[value] ?? value}</span>
								{value === level ? (
									<Check className="ml-auto size-3.5" />
								) : (
									value === defaultLevel && <span className="ml-auto text-xs text-muted-foreground">Default</span>
								)}
							</button>
						))}
						{!levels.length && (
							<div className="p-2 text-sm text-muted-foreground">{unavailable ? "Model unavailable" : "Choose a model"}</div>
						)}
					</div>
				</div>
			</div>
			<div className="flex min-h-9 shrink-0 items-center gap-2 border-t border-border/70 px-3 py-2 text-xs text-muted-foreground">
				{error ? (
					<span role="alert" className="text-destructive">
						{error}
					</span>
				) : failed ? (
					<>
						Could not refresh models.{" "}
						<button type="button" className="underline" onClick={onRetry}>
							Retry
						</button>
					</>
				) : saving ? (
					"Saving…"
				) : session ? (
					"This session only"
				) : (
					"Default for new sessions"
				)}
			</div>
		</div>
	);
}
