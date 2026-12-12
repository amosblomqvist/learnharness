"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { MCP_PORT_MAX, MCP_PORT_MIN, mcpHttpConfigSnippets, type McpSnippet } from "@/src/core";
import { CommitInput, SettingsGroup, SettingsRow, SettingsSection, Toggle } from "./controls.tsx";

type Integration = {
	enabled: boolean;
	port: number;
	running: boolean;
	url: string | null;
	error?: string | null;
	hasToken: boolean;
	httpSnippets: McpSnippet[];
	snippets: McpSnippet[];
	unavailable: string | null;
};

export function IntegrationsSection() {
	const [integration, setIntegration] = useState<Integration | null>(null);
	const [loadError, setLoadError] = useState(false);
	const [actionError, setActionError] = useState("");
	const [busy, setBusy] = useState(false);
	const [revealedToken, setRevealedToken] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		const controller = new AbortController();
		const load = async () => {
			try {
				const response = await fetch("/api/settings/integrations", { cache: "no-store", signal: controller.signal });
				if (!response.ok) throw new Error("Config unavailable");
				const body = (await response.json()) as Integration;
				if (alive) {
					setIntegration(body);
					setLoadError(false);
				}
			} catch (error) {
				if (alive && (error as Error).name !== "AbortError") setLoadError(true);
			}
		};
		void load();
		const timer = window.setInterval(() => void load(), 5000);
		return () => {
			alive = false;
			controller.abort();
			window.clearInterval(timer);
		};
	}, []);

	async function saveMcp(next: { enabled: boolean; port: number }): Promise<boolean> {
		setBusy(true);
		setActionError("");
		setNotice(null);
		try {
			const response = await fetch("/api/settings/integrations", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(next),
			});
			const body = (await response.json()) as Integration & { error?: string };
			if (!response.ok) {
				setActionError(body.error ?? "Could not update MCP settings.");
				return false;
			}
			setIntegration(body);
			return true;
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "Could not update MCP settings.");
			return false;
		} finally {
			setBusy(false);
		}
	}

	async function fetchRevealedToken(): Promise<string | null> {
		const response = await fetch("/api/settings/integrations", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action: "reveal-token" }),
		});
		const body = (await response.json()) as { token?: string; error?: string };
		if (!response.ok || !body.token) {
			throw new Error(body.error ?? "Could not read MCP token.");
		}
		return body.token;
	}

	async function handleCopyToken() {
		setBusy(true);
		setActionError("");
		setNotice(null);
		try {
			const token = revealedToken ?? (await fetchRevealedToken());
			if (!token) return;
			await navigator.clipboard.writeText(token).then(
				() => setNotice("Token copied"),
				() => setNotice("Copy failed. Reveal and copy the token manually."),
			);
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "Could not copy MCP token.");
		} finally {
			setBusy(false);
		}
	}

	async function handleToggleReveal() {
		if (revealedToken) {
			setRevealedToken(null);
			return;
		}
		setBusy(true);
		setActionError("");
		setNotice(null);
		try {
			const token = await fetchRevealedToken();
			setRevealedToken(token);
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "Could not reveal MCP token.");
		} finally {
			setBusy(false);
		}
	}

	async function handleRegenerate() {
		setBusy(true);
		setActionError("");
		setNotice(null);
		try {
			const response = await fetch("/api/settings/integrations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "regenerate-token" }),
			});
			const body = (await response.json()) as Integration & { error?: string };
			if (!response.ok) {
				setActionError(body.error ?? "Could not regenerate MCP token.");
				return;
			}
			setRevealedToken(null);
			setIntegration(body);
			setNotice("Token regenerated");
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "Could not regenerate MCP token.");
		} finally {
			setBusy(false);
		}
	}

	const httpSnippets = integration
		? revealedToken
			? mcpHttpConfigSnippets(integration.url ?? `http://127.0.0.1:${integration.port}/mcp`, revealedToken)
			: integration.httpSnippets
		: [];

	return (
		<SettingsSection
			title="Integrations"
			testid="section-integrations"
			hint="Connect an external agent to your sessions, sources, and knowledge graph through the read-only MCP server."
		>
			{loadError ? (
				<p role="alert">Could not load integration snippets.</p>
			) : !integration ? (
				<p>Loading integrations…</p>
			) : (
				<>
					<SettingsGroup label="HTTP server (while LearnHarness is open)" testid="integrations-http-group">
						<SettingsRow
							label="Start MCP server when LearnHarness opens"
							hint="Runs a loopback Streamable HTTP server inside LearnHarness. Works in both source checkouts and the desktop app."
						>
							<Toggle
								label="Start MCP server when LearnHarness opens"
								checked={integration.enabled}
								disabled={busy}
								onChange={(enabled) => void saveMcp({ enabled, port: integration.port })}
							/>
						</SettingsRow>
						<SettingsRow label="Port" hint={`Loopback 127.0.0.1 port (${MCP_PORT_MIN}–${MCP_PORT_MAX}, default 3333).`}>
							<CommitInput
								type="number"
								min={MCP_PORT_MIN}
								max={MCP_PORT_MAX}
								step={1}
								value={String(integration.port)}
								ariaLabel="MCP HTTP port"
								testid="mcp-port-input"
								disabled={busy}
								onCommit={async (next) => {
									if (!/^\d+$/.test(next)) {
										setActionError(`Port must be an integer between ${MCP_PORT_MIN} and ${MCP_PORT_MAX}.`);
										return false;
									}
									const port = Number(next);
									if (!Number.isInteger(port) || port < MCP_PORT_MIN || port > MCP_PORT_MAX) {
										setActionError(`Port must be an integer between ${MCP_PORT_MIN} and ${MCP_PORT_MAX}.`);
										return false;
									}
									return saveMcp({ enabled: integration.enabled, port });
								}}
							/>
						</SettingsRow>
						<SettingsRow label="Status" testid="mcp-status-row">
							<span data-testid="mcp-status" className="font-mono text-xs text-muted-foreground">
								{integration.running && integration.url ? `Running at ${integration.url}` : "Stopped"}
							</span>
						</SettingsRow>
						<SettingsRow
							label="Bearer token"
							hint={
								integration.hasToken ? (
									revealedToken ? (
										<code data-testid="mcp-revealed-token" className="break-all font-mono text-[11px] text-foreground select-all">
											{revealedToken}
										</code>
									) : (
										"Stored locally in mcp-credentials.json."
									)
								) : (
									"Generated automatically the first time you enable the server."
								)
							}
						>
							<div className="flex shrink-0 items-center gap-1.5">
								{integration.hasToken && (
									<>
										<Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void handleCopyToken()}>
											Copy token
										</Button>
										<Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void handleToggleReveal()}>
											{revealedToken ? "Hide token" : "Reveal token"}
										</Button>
									</>
								)}
								<Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void handleRegenerate()}>
									Regenerate
								</Button>
							</div>
						</SettingsRow>
						{(actionError || integration.error) && (
							<p role="alert" data-testid="mcp-error" className="text-xs text-error">
								{actionError || integration.error}
							</p>
						)}
					</SettingsGroup>

					<SettingsGroup label="HTTP client snippets" testid="integrations-http-snippets">
						<p className="text-xs text-muted-foreground">
							{revealedToken
								? "Snippets below include your revealed bearer token. Click Hide token to mask it again."
								: "Replace <token> with your bearer token (use Copy token or Reveal token above)."}
						</p>
						{httpSnippets.map((snippet) => (
							<div key={`http-${snippet.title}`} className="mt-3 space-y-2 first:mt-1">
								<div className="flex items-center justify-between gap-2">
									<h3 className="text-sm font-medium">{snippet.title}</h3>
									<button
										type="button"
										className="rounded border px-2 py-1 text-xs"
										onClick={() => {
											void navigator.clipboard
												.writeText(snippet.text)
												.then(() => setNotice(`${snippet.title} copied`))
												.catch(() => setNotice("Copy failed. Select the snippet manually."));
										}}
									>
										Copy {snippet.title}
									</button>
								</div>
								<p className="text-xs text-muted-foreground">{snippet.location}</p>
								<pre className="overflow-x-auto rounded border bg-muted/30 p-3 text-xs select-text">
									<code>{snippet.text}</code>
								</pre>
								{snippet.title === "Codex" && (
									<p className="text-xs text-muted-foreground">
										Codex also supports <code>bearer_token_env_var = &quot;LH_MCP_TOKEN&quot;</code> if you prefer storing the token in an environment variable.
									</p>
								)}
							</div>
						))}
					</SettingsGroup>

					<SettingsGroup label="Local stdio server (source checkout)" testid="integrations-stdio-snippets">
						<p className="text-xs text-muted-foreground">
							Spawns the MCP server on demand even while LearnHarness is closed. Requires this repository and its Node dependencies to remain installed.
						</p>
						{integration.unavailable ? (
							<p role="status" className="mt-2 text-sm">
								{integration.unavailable}
							</p>
						) : (
							integration.snippets.map((snippet) => (
								<div key={`stdio-${snippet.title}`} className="mt-3 space-y-2 first:mt-1">
									<div className="flex items-center justify-between gap-2">
										<h3 className="text-sm font-medium">{snippet.title}</h3>
										<button
											type="button"
											className="rounded border px-2 py-1 text-xs"
											onClick={() => {
												void navigator.clipboard
													.writeText(snippet.text)
													.then(() => setNotice(`${snippet.title} stdio copied`))
													.catch(() => setNotice("Copy failed. Select the snippet manually."));
											}}
										>
											Copy {snippet.title}
										</button>
									</div>
									<p className="text-xs text-muted-foreground">{snippet.location}</p>
									<pre className="overflow-x-auto rounded border bg-muted/30 p-3 text-xs select-text">
										<code>{snippet.text}</code>
									</pre>
								</div>
							))
						)}
					</SettingsGroup>

					<p aria-live="polite" className="text-xs">
						{notice ?? ""}
					</p>
				</>
			)}
		</SettingsSection>
	);
}
