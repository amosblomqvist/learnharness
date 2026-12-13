"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { FolderOpenIcon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import type { CompanionExpression, CompanionHitZone } from "@/src/core";

export interface CubismCompanionCanvasProps {
	modelUrl: string;
	expression: CompanionExpression;
	speaking: boolean;
	/** Optional 60fps audio envelope (0..1) mapped to Cubism ParamMouthOpenY. */
	audioLevelRef?: RefObject<number>;
	onTapZone?: (zone: CompanionHitZone) => void;
	onHeadPatComplete?: () => void;
	onSwitchToLayered: () => void;
	onChangeModelUrl: (url: string) => void;
	className?: string;
}

type ProbeState =
	| { status: "checking" }
	| { status: "missing"; reason: string }
	| { status: "detected_no_core"; modelName: string }
	| { status: "loading_runtime"; modelName: string }
	| { status: "ready"; modelName: string }
	| { status: "runtime_error"; modelName: string; message: string };

const CUBISM_CORE_URL = "/companion/cubism/live2dcubismcore.min.js";

/** Dynamically inject live2dcubismcore.min.js once on the client. */
function ensureCubismCoreLoaded(src = CUBISM_CORE_URL): Promise<void> {
	if (typeof window === "undefined") return Promise.reject(new Error("SSR"));
	if ((window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
		return Promise.resolve();
	}
	const existing = document.querySelector<HTMLScriptElement>(`script[data-cubism-core="true"]`);
	if (existing) {
		return new Promise((resolve, reject) => {
			if ((window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
				resolve();
				return;
			}
			existing.addEventListener("load", () => resolve(), { once: true });
			existing.addEventListener("error", () => reject(new Error("Cubism Core 脚本加载失败")), { once: true });
		});
	}
	return new Promise((resolve, reject) => {
		const script = document.createElement("script");
		script.src = src;
		script.async = true;
		script.dataset.cubismCore = "true";
		script.onload = () => {
			if ((window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
				resolve();
			} else {
				reject(new Error("脚本已加载但未导出 window.Live2DCubismCore"));
			}
		};
		script.onerror = () => reject(new Error(`无法加载 ${src}`));
		document.head.appendChild(script);
	});
}

function mapCubismHitAreaToZone(hitAreas: readonly string[], relY: number): CompanionHitZone {
	const joined = hitAreas.join(" ").toLowerCase();
	if (/head|hair|crown/.test(joined)) return "head";
	if (/glass/.test(joined)) return "glasses";
	if (/cheek|face/.test(joined)) return "cheek_l";
	if (/hand|arm/.test(joined)) return "hand";
	if (/shoulder/.test(joined)) return "shoulder";
	if (relY < 0.28) return "head";
	if (relY < 0.42) return "cheek_l";
	return "body";
}

/**
 * Real Live2D Cubism WebGL Runtime (PixiJS v7 + pixi-live2d-display-lipsyncpatch).
 *
 * Automatically probes the configured `.model3.json` and `/companion/cubism/live2dcubismcore.min.js`.
 * When both are present, mounts a full 60fps Cubism 4/5 WebGL stage with gaze tracking,
 * real audio ParamMouthOpenY lip-sync, `.exp3.json` expression switching, and unified
 * HitArea / head-pat rubbing callbacks. When assets are not yet placed, shows a clean
 * setup guide with 1-click switch back to the built-in WebGL 2.5D engine.
 */
export function CubismCompanionCanvas({
	modelUrl,
	expression,
	speaking,
	audioLevelRef,
	onTapZone,
	onHeadPatComplete,
	onSwitchToLayered,
	onChangeModelUrl,
	className = "",
}: CubismCompanionCanvasProps) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const [probe, setProbe] = useState<ProbeState>({ status: "checking" });
	const [draftUrl, setDraftUrl] = useState(modelUrl);
	const [probeTick, setProbeTick] = useState(0);

	const livePropsRef = useRef({ expression, speaking, audioLevelRef, onTapZone, onHeadPatComplete });
	livePropsRef.current = { expression, speaking, audioLevelRef, onTapZone, onHeadPatComplete };

	const modelRef = useRef<any>(null);
	const patRef = useRef<{ active: boolean; lastX: number; rubDist: number; completed: boolean }>({
		active: false,
		lastX: 0,
		rubDist: 0,
		completed: false,
	});

	useEffect(() => {
		setDraftUrl(modelUrl);
	}, [modelUrl]);

	// Probe model3.json + live2dcubismcore.min.js, then mount PixiJS Cubism WebGL runtime
	useEffect(() => {
		let cancelled = false;
		let pixiApp: any = null;
		let rafId = 0;
		let resizeObserver: ResizeObserver | null = null;
		let onPointerMoveWindow: ((e: PointerEvent) => void) | null = null;

		async function boot() {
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

				const coreRes = await fetch(CUBISM_CORE_URL, { method: "HEAD", cache: "no-store" });
				if (!coreRes.ok) {
					if (!cancelled) {
						setProbe({ status: "detected_no_core", modelName: mocName });
					}
					return;
				}

				if (cancelled) return;
				setProbe({ status: "loading_runtime", modelName: mocName });

				await ensureCubismCoreLoaded(CUBISM_CORE_URL);
				if (cancelled) return;

				const [PIXI, live2dMod] = await Promise.all([
					import("pixi.js"),
					import("pixi-live2d-display-lipsyncpatch/cubism4"),
				]);
				if (cancelled) return;

				// Register PIXI.Ticker with Live2DModel so physics, blinks, and motions advance smoothly
				(window as unknown as { PIXI?: unknown }).PIXI = PIXI;
				const { Live2DModel } = live2dMod;
				if (typeof Live2DModel.registerTicker === "function") {
					Live2DModel.registerTicker(PIXI.Ticker);
				}

				const host = hostRef.current;
				if (!host) return;
				host.innerHTML = "";

				const app = new PIXI.Application({
					backgroundAlpha: 0,
					antialias: true,
					autoDensity: true,
					resolution: Math.min(window.devicePixelRatio || 1, 2),
					resizeTo: host,
				});
				pixiApp = app;
				host.appendChild(app.view as HTMLCanvasElement);

				const model = await Live2DModel.from(modelUrl, { autoInteract: false });
				if (cancelled) {
					model.destroy();
					app.destroy(true, { children: true, texture: true });
					return;
				}
				modelRef.current = model;
				app.stage.addChild(model);

				const fitModel = () => {
					if (!host || !model) return;
					const w = Math.max(host.clientWidth, 1);
					const h = Math.max(host.clientHeight, 1);
					const mw = model.internalModel?.width || model.width || 1000;
					const mh = model.internalModel?.height || model.height || 1000;
					const scale = Math.min(w / mw, h / mh) * 1.04;
					model.scale.set(scale);
					model.anchor.set(0.5, 1);
					model.x = w * 0.5;
					model.y = h;
				};
				fitModel();

				resizeObserver = new ResizeObserver(() => {
					app.resize();
					fitModel();
				});
				resizeObserver.observe(host);

				// Global cursor gaze focus
				onPointerMoveWindow = (e: PointerEvent) => {
					const rect = host.getBoundingClientRect();
					if (rect.width <= 0 || rect.height <= 0) return;
					model.focus(e.clientX - rect.left, e.clientY - rect.top);
				};
				window.addEventListener("pointermove", onPointerMoveWindow, { passive: true });

				// 60fps real-audio ParamMouthOpenY lip-sync bridge
				let lipPhase = 0;
				const syncLip = () => {
					if (cancelled) return;
					const { speaking: isSpeaking, audioLevelRef: levelRef } = livePropsRef.current;
					const coreModel = model.internalModel?.coreModel as
						| { setParameterValueById?: (id: string, value: number) => void }
						| undefined;
					if (coreModel && typeof coreModel.setParameterValueById === "function") {
						const rawAudio = levelRef?.current ?? 0;
						let mouthVal = 0;
						if (rawAudio > 0.02) {
							mouthVal = Math.min(1, rawAudio * 1.25);
						} else if (isSpeaking) {
							lipPhase += 0.28;
							mouthVal = 0.25 + 0.45 * (0.5 + 0.5 * Math.sin(lipPhase));
						}
						try {
							coreModel.setParameterValueById("ParamMouthOpenY", mouthVal);
						} catch {
							/* Model may not expose ParamMouthOpenY */
						}
					}
					rafId = requestAnimationFrame(syncLip);
				};
				rafId = requestAnimationFrame(syncLip);

				if (!cancelled) {
					setProbe({ status: "ready", modelName: mocName });
				}
			} catch (err) {
				if (!cancelled) {
					setProbe({
						status: "runtime_error",
						modelName: modelUrl,
						message: err instanceof Error ? err.message : "Cubism 运行时初始化失败",
					});
				}
			}
		}

		void boot();
		return () => {
			cancelled = true;
			if (rafId) cancelAnimationFrame(rafId);
			if (onPointerMoveWindow) window.removeEventListener("pointermove", onPointerMoveWindow);
			resizeObserver?.disconnect();
			modelRef.current = null;
			try {
				pixiApp?.destroy(true, { children: true, texture: true });
			} catch {
				/* ignore teardown error */
			}
		};
	}, [modelUrl, probeTick]);

	// Forward expression changes to Cubism `.exp3.json`
	useEffect(() => {
		const model = modelRef.current;
		if (!model || probe.status !== "ready") return;
		try {
			void model.expression(expression);
		} catch {
			/* ignore missing expression preset */
		}
	}, [expression, probe.status]);

	const handleHostPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
		if (probe.status !== "ready" || e.button !== 0) return;
		const rect = e.currentTarget.getBoundingClientRect();
		const relY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
		const model = modelRef.current;
		let hitAreas: string[] = [];
		try {
			if (model && typeof model.hitTest === "function") {
				hitAreas = model.hitTest(e.clientX - rect.left, e.clientY - rect.top) ?? [];
			}
		} catch {
			/* ignore */
		}
		const zone = mapCubismHitAreaToZone(hitAreas, relY);
		if (zone === "head") {
			patRef.current = { active: true, lastX: e.clientX, rubDist: 0, completed: false };
			e.currentTarget.setPointerCapture(e.pointerId);
		} else {
			try {
				void model?.motion?.("TapBody");
			} catch {
				/* ignore */
			}
			livePropsRef.current.onTapZone?.(zone);
		}
	};

	const handleHostPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!patRef.current.active) return;
		const dx = Math.abs(e.clientX - patRef.current.lastX);
		patRef.current.lastX = e.clientX;
		patRef.current.rubDist += dx;
		if (patRef.current.rubDist >= 190 && !patRef.current.completed) {
			patRef.current.completed = true;
			livePropsRef.current.onHeadPatComplete?.();
		}
	};

	const handleHostPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!patRef.current.active) return;
		const wasCompleted = patRef.current.completed;
		patRef.current.active = false;
		if (e.currentTarget.hasPointerCapture(e.pointerId)) {
			e.currentTarget.releasePointerCapture(e.pointerId);
		}
		if (!wasCompleted) {
			livePropsRef.current.onTapZone?.("head");
		}
	};

	return (
		<div className={`relative h-full w-full overflow-hidden ${className}`}>
			{/* Always mounted host div for PixiJS WebGL canvas */}
			<div
				ref={hostRef}
				onPointerDown={handleHostPointerDown}
				onPointerMove={handleHostPointerMove}
				onPointerUp={handleHostPointerUp}
				onPointerCancel={handleHostPointerUp}
				className={`h-full w-full ${probe.status === "ready" ? "block cursor-pointer" : "hidden"}`}
				data-testid="companion-cubism-stage"
			/>

			{probe.status !== "ready" && (
				<div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
					<div className="flex size-10 items-center justify-center rounded-full border border-border bg-muted/50 text-primary">
						<FolderOpenIcon className="size-5" />
					</div>

					<div className="space-y-1">
						<div className="text-xs font-medium text-foreground">Live2D Cubism (.moc3) 引擎</div>
						{probe.status === "checking" && (
							<p className="text-[11px] text-muted-foreground">正在检测模型包与 Cubism Core…</p>
						)}
						{probe.status === "loading_runtime" && (
							<p className="text-[11px] text-muted-foreground">正在初始化 WebGL 渲染器（{probe.modelName}）…</p>
						)}
						{probe.status === "missing" && (
							<p className="text-[11px] leading-relaxed text-muted-foreground">
								{probe.reason}。将 Cubism 4/5 导出的{" "}
								<code className="rounded bg-muted px-1">model.model3.json</code>、
								<code className="rounded bg-muted px-1">.moc3</code> 与贴图放入{" "}
								<code className="rounded bg-muted px-1">public/companion/cubism/</code> 即可渲染。
							</p>
						)}
						{probe.status === "detected_no_core" && (
							<p className="text-[11px] leading-relaxed text-muted-foreground">
								已检测到模型 <code className="rounded bg-muted px-1">{probe.modelName}</code>，还需放入{" "}
								<code className="rounded bg-muted px-1">public/companion/cubism/live2dcubismcore.min.js</code>
								（Live2D 官方 Web SDK Core）。
							</p>
						)}
						{probe.status === "runtime_error" && (
							<p className="text-[11px] leading-relaxed text-destructive">
								Cubism 运行时错误：{probe.message}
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
							title="重新检测并加载模型"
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
						切回内置 WebGL 2.5D 活体引擎
					</button>
				</div>
			)}
		</div>
	);
}
