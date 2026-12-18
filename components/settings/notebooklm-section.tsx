"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2Icon, Loader2Icon, RefreshCwIcon, XCircleIcon } from "lucide-react";
import { FACTORY_SETTINGS, type NotebookLmSettings } from "@/src/core";
import { SettingsGroup, SettingsRow, Toggle } from "./controls.tsx";

interface StatusPayload {
	enabled: boolean;
	connected: boolean;
	authenticated: boolean;
	command: string;
	args: string[];
	notebooks: Array<{ id: string; title: string; sourceCount: number }>;
	error?: string;
}

export function NotebookLmSection({
	notebooklm,
	onSectionChange,
}: {
	notebooklm: NotebookLmSettings | undefined;
	onSectionChange: (next: NotebookLmSettings) => Promise<boolean> | void;
}) {
	const enabled = notebooklm?.enabled ?? FACTORY_SETTINGS.notebooklm.enabled;
	const agentToolEnabled = notebooklm?.agentToolEnabled ?? FACTORY_SETTINGS.notebooklm.agentToolEnabled;
	const savedCommand = notebooklm?.command ?? FACTORY_SETTINGS.notebooklm.command;
	const savedArgs = (notebooklm?.args ?? FACTORY_SETTINGS.notebooklm.args).join(" ");

	const [commandDraft, setCommandDraft] = useState(savedCommand);
	const [argsDraft, setArgsDraft] = useState(savedArgs);
	const [status, setStatus] = useState<StatusPayload | null>(null);
	const [checking, setChecking] = useState(false);
	const [refreshingAuth, setRefreshingAuth] = useState(false);
	const [feedback, setFeedback] = useState<string | null>(null);

	useEffect(() => {
		setCommandDraft(savedCommand);
		setArgsDraft(savedArgs);
	}, [savedCommand, savedArgs]);

	const save = useCallback(
		(patch: Partial<NotebookLmSettings>) => {
			const next: NotebookLmSettings = {
				enabled,
				command: savedCommand,
				args: notebooklm?.args ?? [...FACTORY_SETTINGS.notebooklm.args],
				agentToolEnabled,
				...patch,
			};
			return onSectionChange(next);
		},
		[agentToolEnabled, enabled, notebooklm?.args, onSectionChange, savedCommand],
	);

	const testConnection = useCallback(async () => {
		setChecking(true);
		setFeedback(null);
		try {
			const res = await fetch("/api/notebooklm/status");
			const data = (await res.json()) as StatusPayload;
			setStatus(data);
		} catch (err) {
			setFeedback(err instanceof Error ? err.message : String(err));
		} finally {
			setChecking(false);
		}
	}, []);

	const refreshAuth = useCallback(async () => {
		setRefreshingAuth(true);
		setFeedback(null);
		try {
			const res = await fetch("/api/notebooklm/refresh-auth", { method: "POST" });
			const data = (await res.json()) as { ok?: boolean; message?: string; status?: StatusPayload; error?: string };
			if (data.status) setStatus(data.status);
			setFeedback(data.ok ? (data.message || "已重新加载本机 Cookie") : (data.error || "重载失败"));
		} catch (err) {
			setFeedback(err instanceof Error ? err.message : String(err));
		} finally {
			setRefreshingAuth(false);
		}
	}, []);

	const commitCommand = () => {
		const cmd = commandDraft.trim() || FACTORY_SETTINGS.notebooklm.command;
		const parsedArgs = argsDraft
			.trim()
			.split(/\s+/)
			.filter(Boolean);
		void save({ command: cmd, args: parsedArgs });
	};

	return (
		<div className="flex flex-col gap-3">
			<SettingsGroup label="Integration">
				<SettingsRow
					label="启用 NotebookLM 教辅集成"
					hint="连接本机 NotebookLM MCP 服务器，支持教辅考纲抽取与覆盖率追踪"
				>
					<Toggle
						checked={enabled}
						onChange={(on) => void save({ enabled: on })}
						label="Enable NotebookLM integration"
					/>
				</SettingsRow>
				<SettingsRow
					label="允许教学 / 练习 Agent 实时查教辅"
					hint="向 Prober、Teacher、Practice 注入 query_notebooklm 工具以核对教材原文与例题"
					dimmed={!enabled}
				>
					<Toggle
						checked={agentToolEnabled}
						disabled={!enabled}
						onChange={(on) => void save({ agentToolEnabled: on })}
						label="Enable query_notebooklm agent tool"
					/>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="MCP Server">
				<div className="flex flex-col gap-2 py-1">
					<label className="flex flex-col gap-1">
						<span className="text-xs uppercase tracking-wider text-muted-foreground">Command</span>
						<input
							type="text"
							value={commandDraft}
							disabled={!enabled}
							onChange={(e) => setCommandDraft(e.target.value)}
							onBlur={commitCommand}
							placeholder="notebooklm-mcp-server"
							className="h-8 rounded-sm border border-border bg-background px-2.5 font-mono text-xs text-foreground focus:border-foreground/50 focus:outline-none disabled:opacity-40"
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span className="text-xs uppercase tracking-wider text-muted-foreground">Arguments (空格分隔)</span>
						<input
							type="text"
							value={argsDraft}
							disabled={!enabled}
							onChange={(e) => setArgsDraft(e.target.value)}
							onBlur={commitCommand}
							placeholder="start"
							className="h-8 rounded-sm border border-border bg-background px-2.5 font-mono text-xs text-foreground focus:border-foreground/50 focus:outline-none disabled:opacity-40"
						/>
					</label>
					<div className="mt-1 flex flex-wrap items-center gap-2">
						<button
							type="button"
							disabled={!enabled || checking}
							onClick={() => void testConnection()}
							className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
						>
							{checking ? <Loader2Icon className="size-3.5 animate-spin" /> : <RefreshCwIcon className="size-3.5" />}
							测试连接并拉取笔记本
						</button>
						<button
							type="button"
							disabled={!enabled || refreshingAuth}
							onClick={() => void refreshAuth()}
							className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border bg-background px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
						>
							{refreshingAuth && <Loader2Icon className="size-3.5 animate-spin" />}
							重载 Cookie
						</button>
					</div>

					{status && (
						<div className="mt-2 rounded-sm border border-border/80 bg-muted/30 p-3 text-xs">
							<div className="flex items-center gap-2 font-medium">
								{status.authenticated ? (
									<>
										<CheckCircle2Icon className="size-4 text-emerald-500" />
										<span>已连通 NotebookLM（共 {status.notebooks.length} 个笔记本）</span>
									</>
								) : (
									<>
										<XCircleIcon className="size-4 text-destructive" />
										<span>未完成认证或连接失败</span>
									</>
								)}
							</div>
							{status.error && (
								<p className="mt-1.5 font-mono text-[11px] text-destructive/90">{status.error}</p>
							)}
							{!status.authenticated && (
								<p className="mt-1.5 text-muted-foreground">
									若提示登录态过期，请在终端执行 <code className="rounded bg-background px-1 py-0.5">notebooklm-mcp-server auth</code> 后点击「重载 Cookie」。
								</p>
							)}
						</div>
					)}
					{feedback && <p className="text-xs text-muted-foreground">{feedback}</p>}
				</div>
			</SettingsGroup>
		</div>
	);
}
