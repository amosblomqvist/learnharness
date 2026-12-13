"use client";

import { useEffect, useState, type RefObject } from "react";
import { FolderOpenIcon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import type { CompanionExpression } from "@/src/core";

export interface CubismCompanionCanvasProps {
	modelUrl: string;
	expression: CompanionExpression;
	speaking: boolean;
	/** Optional 60fps audio envelope (0..1) mapped to Cubism ParamMouthOpenY once loaded. */
	audioLevelRef?: RefObject<number>;
	onSwitchToLayered: () => void;
	onChangeModelUrl: (url: string) => void;
	className?: string;
}

type ProbeState =
	| { status: "checking" }
	| { status: "missing"; reason: string }
	| { status: "detected_no_core"; modelName: string }
	| { status: "ready"; modelName: string };

/**
 * Standard Live2D Cubism Web SDK (`.model3.json` / `.moc3`) drop-in slot.
 *
 * Probes the configured `.model3.json` and `/companion/cubism/live2dcubismcore.min.js`.
 * Until the user exports a `.moc3` bundle from Live2D Cubism Editor 5.3 into
 * `public/companion/cubism/`, displays a crisp guided setup card with 1-click
 * fallback to the built-in 36-layer live engine.
 */
export function CubismCompanionCanvas({
	modelUrl,
	expression,
	speaking,
	audioLevelRef,
	onSwitchToLayered,
	onChangeModelUrl,
	className = "",
}: CubismCompanionCanvasProps) {
	const [probe, setProbe] = useState<ProbeState>({ status: "checking" });
	const [draftUrl, setDraftUrl] = useState(modelUrl);
	const [probeTick, setProbeTick] = useState(0);

	useEffect(() => {
		setDraftUrl(modelUrl);
	}, [modelUrl]);

	useEffect(() => {
		let cancelled = false;
		async function check() {
			setProbe({ status: "checking" });
			try {
				const res = await fetch(modelUrl, { cache: "no-store" });
				if (!res.ok) {
					if (!cancelled) {
						setProbe({
							status: "missing",
							reason: `未检测到 ${modelUrl}（HTTP ${res.status}）`,
						});
					}
					return;
				}
				const json = (await res.json()) as { FileReferences?: { Moc?: string } };
				const mocName = json?.FileReferences?.Moc ?? "model.moc3";
				const coreRes = await fetch("/companion/cubism/live2dcubismcore.min.js", { method: "HEAD", cache: "no-store" });
				if (!coreRes.ok) {
					if (!cancelled) {
						setProbe({ status: "detected_no_core", modelName: mocName });
					}
					return;
				}
				if (!cancelled) {
					setProbe({ status: "ready", modelName: mocName });
				}
			} catch {
				if (!cancelled) {
					setProbe({
						status: "missing",
						reason: `未检测到 ${modelUrl}`,
					});
				}
			}
		}
		void check();
		return () => {
			cancelled = true;
		};
	}, [modelUrl, probeTick]);

	return (
		<div className={`flex flex-col items-center justify-center gap-3 p-4 text-center ${className}`}>
			<div className="flex size-10 items-center justify-center rounded-full border border-border bg-muted/50 text-primary">
				<FolderOpenIcon className="size-5" />
			</div>

			<div className="space-y-1">
				<div className="text-xs font-medium text-foreground">Live2D Cubism (.moc3) 扩展槽</div>
				{probe.status === "checking" && (
					<p className="text-[11px] text-muted-foreground">正在检测模型包…</p>
				)}
				{probe.status === "missing" && (
					<p className="text-[11px] leading-relaxed text-muted-foreground">
						{probe.reason}。将 Cubism 5.3 导出的 <code className="rounded bg-muted px-1">model.model3.json</code>、
						<code className="rounded bg-muted px-1">.moc3</code> 与贴图放入{" "}
						<code className="rounded bg-muted px-1">public/companion/cubism/</code> 即可启用。
					</p>
				)}
				{probe.status === "detected_no_core" && (
					<p className="text-[11px] leading-relaxed text-muted-foreground">
						已检测到模型 <code className="rounded bg-muted px-1">{probe.modelName}</code>，但缺少{" "}
						<code className="rounded bg-muted px-1">public/companion/cubism/live2dcubismcore.min.js</code>（Live2D Cubism Web SDK Core）。
					</p>
				)}
				{probe.status === "ready" && (
					<p className="text-[11px] leading-relaxed text-emerald-600 dark:text-emerald-400">
						已就绪：{probe.modelName}（当前状态：{expression}{speaking || (audioLevelRef?.current ?? 0) > 0.02 ? " · 说话中" : ""}）
					</p>
				)}
			</div>

			<form
				className="flex w-full max-w-[230px] items-center gap-1"
				onSubmit={(e) => {
					e.preventDefault();
					const next = draftUrl.trim();
					if (next) onChangeModelUrl(next);
					setProbeTick((n) => n + 1);
				}}
			>
				<input
					type="text"
					value={draftUrl}
					onChange={(e) => setDraftUrl(e.target.value)}
					aria-label="Cubism model3.json URL"
					className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-[10px] text-foreground outline-none focus:border-primary"
				/>
				<button
					type="submit"
					title="重新检测模型"
					className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<RefreshCwIcon className="size-3.5" />
				</button>
			</form>

			<button
				type="button"
				onClick={onSwitchToLayered}
				className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
			>
				<SparklesIcon className="size-3.5" />
				切回内置 36 层活体立绘
			</button>
		</div>
	);
}
