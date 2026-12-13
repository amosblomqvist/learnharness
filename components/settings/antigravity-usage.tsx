"use client";
import { useEffect, useRef, useState } from "react";
import type { AntigravityQuotaBucket, AntigravityUsageResult } from "@/src/core";
import { Button } from "@/components/ui/button";

const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

function remaining(bucket: AntigravityQuotaBucket): string {
	const fraction = bucket.remainingFraction;
	if (fraction !== undefined) {
		const value = fraction > 0 && fraction < 0.001 ? `<${percent.format(0.001)}`
			: fraction > 0.999 && fraction < 1 ? `>${percent.format(0.999)}`
				: percent.format(fraction);
		return `${value} remaining`;
	}
	return bucket.remainingAmount === undefined ? "Unavailable" : `${bucket.remainingAmount.toLocaleString()} remaining`;
}

export function AntigravityUsage({ ready }: { ready: boolean }) {
	const [result, setResult] = useState<AntigravityUsageResult | null>(null);
	const [checking, setChecking] = useState(false);
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);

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
			if (!controller.signal.aborted) setResult(value);
		} catch {
			if (!controller.signal.aborted) setResult({ state: "unavailable" });
		} finally {
			if (request.current === controller) {
				request.current = null;
				if (!controller.signal.aborted) setChecking(false);
			}
		}
	};

	const checkedAt = result?.state !== "busy" ? result?.checkedAt : undefined;
	return <div className="space-y-2 text-xs text-muted-foreground" data-testid="antigravity-usage">
		<div className="flex flex-wrap items-center gap-3">
			<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={!ready || checking} onClick={() => void refresh()}>Refresh usage</Button>
			{checking && <span role="status">Checking…</span>}
			{result?.state === "busy" && <span role="status">Antigravity is busy. Try again when it’s idle.</span>}
			{result?.state === "unavailable" && <span role="status">Usage unavailable.</span>}
			{checkedAt && <span>Last checked: <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString()}</time></span>}
		</div>
		{result?.state === "available" && <ul aria-label="Antigravity quota groups" className="space-y-2">
			{result.groups.map((group, index) => <li key={index}>
				<strong className="font-medium text-foreground">{group.name}</strong>
				{group.buckets.length === 0 ? <p>Quota details unavailable.</p> : <ul>
					{group.buckets.map((bucket, bucketIndex) => <li key={bucketIndex}>
						{bucket.name}{bucket.window && bucket.window !== bucket.name ? ` (${bucket.window})` : ""}: {remaining(bucket)}
						{bucket.resetAt && <> · Resets <time dateTime={bucket.resetAt}>{new Date(bucket.resetAt).toLocaleString()}</time></>}
					</li>)}
				</ul>}
			</li>)}
		</ul>}
	</div>;
}
