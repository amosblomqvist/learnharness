"use client";
import { useEffect, useRef, useState } from "react";
import type { AntigravityQuotaBucket, AntigravityUsageResult } from "@/src/core";
import { Button } from "@/components/ui/button";

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const relativeTime = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
const MINUTE_MS = 60_000;

function relativeTimestamp(timestamp: number, now: number): string | null {
	if (!Number.isFinite(timestamp)) return null;
	const delta = timestamp - now;
	const minutes = Math.floor(Math.abs(delta) / MINUTE_MS);
	if (!minutes) return delta > 0 ? relativeTime.format(1, "minute") : relativeTime.format(0, "second");
	const sign = Math.sign(delta);
	if (minutes < 60) return relativeTime.format(sign * minutes, "minute");
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return relativeTime.format(sign * hours, "hour");
	return relativeTime.format(sign * Math.floor(hours / 24), "day");
}

function remaining(bucket: AntigravityQuotaBucket): string {
	const fraction = bucket.remainingFraction;
	if (fraction !== undefined) {
		const value = fraction > 0 && fraction < 0.001 ? `<${percent.format(0.001)}`
			: fraction > 0.999 && fraction < 1 ? `>${percent.format(0.999)}`
				: percent.format(fraction);
		return `${value} remaining`;
	}
	return bucket.remainingAmount === undefined ? "Unavailable" : `${bucket.remainingAmount.toLocaleString("en-US")} remaining`;
}

export function AntigravityUsage({ ready }: { ready: boolean }) {
	const [result, setResult] = useState<AntigravityUsageResult | null>(null);
	const [checking, setChecking] = useState(false);
	const [now, setNow] = useState(0);
	const checkedAt = result?.state !== "busy" ? result?.checkedAt : undefined;
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);
	useEffect(() => {
		if (!checkedAt) return;
		// Both labels age locally. Wake sooner if a scheduled reset crosses
		// the boundary before the next minute, but never refresh the quota.
		let delay = MINUTE_MS;
		const clock = Date.now();
		if (result?.state === "available") for (const { buckets } of result.groups) for (const { resetAt } of buckets) {
			if (!resetAt) continue;
			const reset = Date.parse(resetAt);
			if (reset > now) delay = Math.min(delay, Math.max(1, reset - clock));
		}
		const timer = setTimeout(() => setNow(Date.now()), delay);
		return () => clearTimeout(timer);
	}, [checkedAt, now, result]);

	const refresh = async () => {
		if (!ready || request.current) return;
		const controller = new AbortController();
		request.current = controller;
		setChecking(true);
		setResult(null);
		try {
			const response = await fetch("/api/antigravity/usage", {
				method: "POST",
				headers: { "x-learnharness-antigravity": "1" },
				cache: "no-store",
				signal: controller.signal,
			});
			const value: AntigravityUsageResult = response.ok ? await response.json()
				: response.status === 409 ? { state: "busy" } : { state: "unavailable" };
			if (!controller.signal.aborted) {
				setNow(Date.now());
				setResult(value);
			}
		} catch {
			if (!controller.signal.aborted) setResult({ state: "unavailable" });
		} finally {
			if (request.current === controller) {
				request.current = null;
				if (!controller.signal.aborted) setChecking(false);
			}
		}
	};

	const age = checkedAt ? relativeTimestamp(Math.min(Date.parse(checkedAt), now), now) : null;
	return <div className="space-y-2 text-xs text-muted-foreground" data-testid="antigravity-usage">
		<div className="flex flex-wrap items-center gap-3">
			<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={!ready || checking} onClick={() => void refresh()}>Refresh usage</Button>
			{checking && <span role="status">Checking…</span>}
			{result?.state === "busy" && <span role="status">Antigravity is busy. Try again when it’s idle.</span>}
			{result?.state === "unavailable" && <span role="status">Usage unavailable.</span>}
			{result?.state === "timeout" && <span role="status">Usage check timed out. Try Refresh usage again.</span>}
			{age && <span>Last checked: <time dateTime={checkedAt}>{age}</time></span>}
		</div>
		{result?.state === "available" && <ul aria-label="Antigravity quota groups" className="space-y-2">
			{result.groups.map((group, index) => <li key={index}>
				<strong className="font-medium text-foreground">{group.name}</strong>
				{group.buckets.length === 0 ? <p>Quota details unavailable.</p> : <ul>
					{group.buckets.map((bucket, bucketIndex) => {
						const reset = bucket.resetAt ? Date.parse(bucket.resetAt) : NaN;
						const resetLabel = relativeTimestamp(reset, now);
						return <li key={bucketIndex}>
							{bucket.name}{bucket.window && bucket.window !== bucket.name ? ` (${bucket.window})` : ""}: {remaining(bucket)}
							{resetLabel && <> · {now - reset < MINUTE_MS ? "Resets " : "Scheduled reset: "}<time dateTime={bucket.resetAt}>{resetLabel}</time></>}
						</li>;
					})}
				</ul>}
			</li>)}
		</ul>}
	</div>;
}
