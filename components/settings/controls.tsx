"use client";

import { useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function SettingsSection({
	title,
	hint,
	children,
	testid,
}: {
	title: string;
	hint?: string;
	children: React.ReactNode;
	testid?: string;
}) {
	return (
		<section data-testid={testid} className="px-8 py-6"><div className="max-w-[640px]">
			<h2 className="font-ui text-[22px] font-normal tracking-[-0.4px] text-foreground">{title}</h2>
			{hint && <p className="mt-1 text-[13px] text-jlt-mute">{hint}</p>}
			<div className="mt-5 flex flex-col gap-3">{children}</div></div>
		</section>
	);
}

export function SettingsGroup({
	label,
	children,
	testid,
}: {
	label: string;
	children: React.ReactNode;
	testid?: string;
}) {
	return (
		<div data-testid={testid} className="mt-6 first:mt-0">
			<p className="mb-1.5 text-[13px] text-jlt-mute">{label}</p>
			<div className="flex flex-col gap-2">{children}</div>
		</div>
	);
}

export function SettingsRow({
	label,
	hint,
	children,
	testid,
	dimmed,
}: {
	label: string;
	hint?: ReactNode;
	children: React.ReactNode;
	testid?: string;
	/** Dims the whole row and locks the control when it is inert. */
	dimmed?: boolean;
}) {
	return (
		<div data-testid={testid} className={cn("flex items-center justify-between gap-4 border-b border-border py-2.5", dimmed && "opacity-40")}>
			<span className="min-w-0">
				<span className="block font-ui text-sm text-foreground">{label}</span>
				{hint && <span className="block text-[12.5px] text-jlt-mute">{hint}</span>}
			</span>
			{children}
		</div>
	);
}

/** `unavailable` lets callers gate clicks without native disabling; `disabled`
 * keeps native button semantics. */
export function SettingsMenuTrigger({
	value, unavailable, disabled, className, ...props
}: Omit<ComponentPropsWithRef<"button">, "value" | "children"> & {
	value: string;
	unavailable?: boolean;
}) {
	return <button
		type="button"
		{...props}
		disabled={disabled}
		className={cn(
			"flex h-7 items-center gap-1 rounded-sm border border-border bg-background px-1.5 font-ui text-xs text-foreground transition-colors",
			disabled || unavailable ? "cursor-not-allowed" : "hover:border-muted-foreground/50",
			className,
		)}
	>
		<span className="min-w-0 flex-1 truncate">{value}</span>
	</button>;
}

export function SettingsSegmentedControl<T extends string>({ label, options, value, disabled, testidPrefix, onChange }: {
	label: string;
	options: readonly { value: T; label: string }[];
	value: T;
	disabled?: boolean;
	testidPrefix?: string;
	onChange: (value: T) => void;
}) {
	return <div role="radiogroup" aria-label={label} className="flex rounded-lg border border-border/60 bg-muted/30 p-0.5">
		{options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value}
			data-testid={testidPrefix ? `${testidPrefix}-${option.value}` : undefined}
			disabled={disabled} onClick={() => onChange(option.value)}
			className={cn("h-8 rounded-md px-3 text-sm font-medium transition-colors",
				option.value === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
			{option.label}
		</button>)}
	</div>;
}

export function Toggle({
	checked,
	disabled,
	onChange,
	label,
	discIcon,
	title,
}: {
	checked: boolean;
	disabled?: boolean;
	onChange: (next: boolean) => void;
	label: string;
	/** Replaces the plain disc, same size and slide. */
	discIcon?: ReactNode;
	title?: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			{...(title ? { title } : {})}
			disabled={disabled}
			data-testid={`toggle-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
			onClick={() => onChange(!checked)}
			className={cn(
				"relative h-4.5 w-8 shrink-0 rounded-full border border-border transition-colors",
				checked ? "bg-(--lh-accent)" : "bg-muted",
				disabled && "cursor-not-allowed",
			)}
		>
			{discIcon ? (
				<span
					className={cn(
						"absolute left-0 top-0.5 flex size-3 items-center justify-center rounded-full transition-transform",
						checked ? "translate-x-4 text-foreground" : "translate-x-0.5 text-muted-foreground",
					)}
				>
					{discIcon}
				</span>
			) : (
				<span
					className={cn(
						"absolute left-0 top-0.5 size-3 rounded-full transition-transform",
						checked ? "translate-x-4 bg-foreground" : "translate-x-0.5 bg-muted-foreground",
					)}
				/>
			)}
		</button>
	);
}

/** false keeps a rejected or unsaved draft. */
export type SettingsCommitResult = boolean | Promise<boolean>;

/** Commits on blur and Enter, not per keystroke: every commit is a section PUT. */
export function CommitInput({
	value,
	placeholder,
	onCommit,
	ariaLabel,
	testid,
	type = "text",
	disabled,
	min,
	max,
	step,
}: {
	/** "" = unset. Mirrors the stored record, so after a normalized commit the
	 *  field snaps to the stored value. */
	value: string;
	placeholder?: string;
	onCommit: (next: string) => SettingsCommitResult;
	ariaLabel: string;
	testid?: string;
	type?: "text" | "number";
	disabled?: boolean;
	min?: number;
	max?: number;
	step?: number;
}) {
	// Keep the native editing buffer: number inputs can display an incomplete
	// token while exposing value="" and badInput=true. Writing a controlled
	// value back on blur/render would erase text we cannot reconstruct.
	const [initialValue] = useState(value);
	const [, renderAcknowledgement] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const dirty = useRef(false);
	const revision = useRef(0);
	const latestCommit = useRef(0);
	const pending = useRef(new Set<number>());
	useLayoutEffect(() => {
		if (!dirty.current && input.current && input.current.value !== value) {
			input.current.value = value;
		}
	});

	const commit = async (element: HTMLInputElement) => {
		if (disabled || !dirty.current || element.validity?.badInput) return;
		const version = revision.current;
		if (pending.current.has(version)) return;
		const next = element.value.trim();
		if (next === value && pending.current.size === 0) {
			dirty.current = false;
			renderAcknowledgement((n) => n + 1);
			return;
		}
		const ticket = ++latestCommit.current;
		pending.current.add(version);
		try {
			const accepted = await onCommit(next);
			if (accepted && input.current === element && revision.current === version && latestCommit.current === ticket) {
				dirty.current = false;
				// Reconcile even when normalization accepted the old canonical value.
				renderAcknowledgement((n) => n + 1);
			}
		} catch {
			// Domain adapters own error presentation; a rejected save keeps text.
		} finally {
			pending.current.delete(version);
		}
	};
	return (
		<input
			ref={input}
			type={type}
			defaultValue={initialValue}
			placeholder={placeholder}
			aria-label={ariaLabel}
			data-testid={testid}
			disabled={disabled}
			min={min}
			max={max}
			step={step}
			onInput={() => {
				dirty.current = true;
				revision.current++;
			}}
			onBlur={(e) => { void commit(e.currentTarget); }}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.currentTarget.blur();
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					e.currentTarget.blur();
				}
			}}
			className="h-7 w-40 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
		/>
	);
}