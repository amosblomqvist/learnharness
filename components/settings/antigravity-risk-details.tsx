"use client";

const REMAINING_DEFAULT_FACTORS = [
	{
		factor: "External agent loop (Pi) & parked MCP tools",
		behavior:
			"Disables ACP fs/terminal, suppresses run_workflow/search_web, declines other native tools, and parks HTTP MCP calls while Pi executes LearnHarness tools.",
		reason:
			"Google's boundary between a permitted ACP UI with MCP and a prohibited raw model proxy for an external agent loop remains a Section 6(b) grey area; unmodified agy acp + MCP loops have been flagged.",
		impact: "Primary factor",
	},
	{
		factor: "First turn of each new side-question thread",
		behavior:
			"Each newly anchored side thread starts a fresh tool-less session/new with a <lesson> snapshot to preserve the teacher spoiler boundary; follow-ups in that thread fork via session/fork.",
		reason:
			"Opening many separate side threads in one lesson creates multiple short-lived tool-less sessions, and returning after advancing the lesson triggers a replay.",
		impact: "Low to moderate",
	},
	{
		factor: "Unavoidable cold-start replays",
		behavior:
			"Model ID switches, history edits, or pruned/expired checkpoints start a fresh session/new with serialized [user]/[assistant]/[tool call] history (up to the 190 KB request limit inline + read-only MCP store).",
		reason:
			"Frequent synthetic replays look less like native editor continuation and more like stateless host replay; replays near the request limit make each one larger.",
		impact: "Low to moderate",
	},
	{
		factor: "Post-login login --status & usage check",
		behavior:
			"Once after OAuth sign-in, on manual Refresh usage, and when Session stats open with an Antigravity model and the cached quota is older than 5 minutes, runs agy login --status (account email) and agy usage --json (quotas).",
		reason:
			"Accounts combining agy acp with headless agy -p \"/usage\" checks have appeared in automated flag reports; LearnHarness uses the documented agy usage command instead, and a single post-login check (15-minute cache) is quieter than polling.",
		impact: "Low (higher if checked repeatedly)",
	},
	{
		factor: "Undocumented local CLI / profile mechanisms",
		behavior:
			"Per-worker ephemeral --gemini-dir with mcp_config.json (timeoutSeconds: -1, eager: true), _meta.antigravity.disabledTools, and the keyring-unavailable marker.",
		reason:
			"Non-credential local workarounds, but they deviate from minimal editor ACP usage and can break across CLI updates.",
		impact: "Low (enforcement) / Moderate (fragility)",
	},
	{
		factor: "Account & network multipliers (outside LearnHarness)",
		behavior:
			"VPN/exit-IP hops, region/payments-profile mismatches, multi-machine/account sharing, or an account that has already used its one-time appeal.",
		reason:
			"Trust & Safety classifiers combine traffic patterns with IP/account signals. On a previously reinstated account, a second false positive can be permanent.",
		impact: "High blast-radius multiplier",
	},
] as const;

const OPT_IN_FACTORS = [
	{
		name: "ACK context preloading",
		tier: "Moderate",
		detail:
			"Splits prompts over 190 KB into sequential hidden session/prompt turns instructing the model to reply \"ACK\", resembling proxy prompt-stuffing.",
	},
	{
		name: "Auto-retry empty responses",
		tier: "Moderate",
		detail:
			"Automatically sends a synthetic follow-up prompt after thinking-only stops without a direct user action.",
	},
	{
		name: "Allow plugin inference",
		tier: "Moderate (plugin-dependent)",
		detail:
			"Exposes Antigravity models to LearnHarness plugins, which can issue arbitrary tool-less or looping prompts.",
	},
	{
		name: "Allow background use",
		tier: "Moderate to high",
		detail:
			"Allows Antigravity as the compaction model, queued follow-up wakes without a click, background subagent jobs, graph extraction, and (with plugin inference) background plugin calls without a direct user turn.",
	},
] as const;

/** Offline, in-app technical breakdown corresponding to `docs/antigravity-tos-risks.md`. */
export function AntigravityRiskDetails() {
	return (
		<div data-testid="antigravity-risk-details" className="mt-3 space-y-4 text-xs leading-relaxed text-muted-foreground">
			<p className="rounded-sm border border-border bg-muted/30 p-2.5">
				<strong className="font-medium text-foreground">Engineering snapshot (December 2026):</strong> This is LearnHarness’s
				own technical assessment, not legal advice or an official rating from Google. Google does not disclose its automated{" "}
				<code className="font-mono text-foreground">policy_guardian</code> classifier rules, and enforcement can change at any time.
			</p>

			<section className="space-y-1.5">
				<h3 className="font-medium text-foreground">1. Google’s Terms vs. Real-World Enforcement</h3>
				<p>
					Section 6 of the{" "}
					<a
						href="https://antigravity.google/terms/"
						target="_blank"
						rel="noopener noreferrer"
						className="underline underline-offset-2 hover:text-foreground"
					>
						Google Antigravity Additional Terms of Service
					</a>{" "}
					and the{" "}
					<a
						href="https://antigravity.google/docs/faq"
						target="_blank"
						rel="noopener noreferrer"
						className="underline underline-offset-2 hover:text-foreground"
					>
						Antigravity FAQ
					</a>{" "}
					permit running the unmodified <code className="font-mono text-foreground">agy</code> harness over supported interfaces
					such as ACP, headless CLI (<code className="font-mono text-foreground">agy -p</code>), and MCP servers, while prohibiting:
					(a) extracting or reusing OAuth credentials outside the official runtime, (b) bypassing the runtime or repurposing it as a{" "}
					<strong className="font-medium text-foreground">raw model proxy for an external agent loop or inference backend</strong>,
					and (c) sharing, pooling, or reselling individual entitlements.
				</p>
				<ul className="list-disc space-y-1 pl-4">
					<li>
						<strong className="font-medium text-foreground">Antigravity-only scope:</strong> Suspensions apply to Antigravity
						access only and do not suspend your broader Google account (Gmail, Drive, Photos).
					</li>
					<li>
						<strong className="font-medium text-foreground">Single-appeal policy:</strong> Google offers an appeal form for an
						initial <code className="font-mono text-foreground">403 TOS_VIOLATION</code> suspension, but accounts reinstated once
						and flagged a second time face <strong className="font-medium text-foreground">permanent Antigravity suspension with no further appeal</strong>.
					</li>
					<li>
						<strong className="font-medium text-foreground">Opaque automated checks:</strong> Support cannot inspect classifier
						triggers or expedite reviews (appeals run in periodic cycles over days or weeks with no outbound email), and{" "}
						<code className="font-mono text-foreground">--disable-telemetry</code> does not disable server-side anti-abuse inspection.
					</li>
				</ul>
			</section>

			<section className="space-y-1.5">
				<h3 className="font-medium text-foreground">2. What LearnHarness Guarantees</h3>
				<ul className="list-disc space-y-1 pl-4">
					<li>Runs only the unmodified official <code className="font-mono text-foreground">agy</code> binary (no patching).</li>
					<li>Zero OAuth token extraction or direct Google API calls; ambient <code className="font-mono text-foreground">GEMINI_API_KEY</code> / <code className="font-mono text-foreground">GOOGLE_API_KEY</code> / Vertex env vars are scrubbed.</li>
					<li>Honest ACP <code className="font-mono text-foreground">clientInfo</code> (<code className="font-mono text-foreground">learnharness</code>); never spoofs Zed, JetBrains, Android Studio, or Xcode.</li>
					<li>Preserves Antigravity’s base system prompt via <code className="font-mono text-foreground">_meta.antigravity.systemPrompt.append</code> with honest ACP/MCP framing.</li>
				</ul>
			</section>

			<section className="space-y-1.5">
				<h3 className="font-medium text-foreground">3. Default-Mode Mitigations Already Active</h3>
				<ul className="list-disc space-y-1 pl-4">
					<li>
						<strong className="font-medium text-foreground">Native session continuity:</strong> Live worker parking across tool waits
						(up to 150 s on CLI) plus a non-destructive 4-entry <code className="font-mono text-foreground">session/fork</code> ring
						sending only new user deltas.
					</li>
					<li>
						<strong className="font-medium text-foreground">Single-prompt cold-start replays:</strong> Unavoidable cold replays
						are one prompt within the 190 KB request limit; older turns go to the local read-only Inline-MCP context store.
					</li>
					<li>
						<strong className="font-medium text-foreground">Isolated side-question threads:</strong> Follow-ups and retries within
						a side thread continue via per-thread <code className="font-mono text-foreground">session/fork</code> checkpoints.
					</li>
					<li>
						<strong className="font-medium text-foreground">No routine background probes:</strong> Account email and{" "}
						<code className="font-mono text-foreground">agy usage</code> quotas cache for 15 minutes (auto-checked once after sign-in,
						otherwise on <strong className="font-medium text-foreground">Refresh usage</strong> or when Session stats open with an Antigravity model and the cache is older than 5 minutes), startup/enable do not spawn
						discovery, unapproved native tools use <code className="font-mono text-foreground">reject_once</code>, and hidden
						auto-retries/background loops are off.
					</li>
				</ul>
			</section>

			<section className="space-y-1.5">
				<h3 className="font-medium text-foreground">4. Remaining Risk Factors in Default Mode</h3>
				<div className="overflow-x-auto rounded-sm border border-border">
					<table className="w-full border-collapse text-left text-[11px]">
						<thead>
							<tr className="border-b border-border bg-muted/40 text-foreground">
								<th className="p-2 font-medium">Factor</th>
								<th className="p-2 font-medium">Behavior &amp; Section 6(b) relevance</th>
								<th className="p-2 font-medium whitespace-nowrap">Impact</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-border">
							{REMAINING_DEFAULT_FACTORS.map((row) => (
								<tr key={row.factor} className="align-top">
									<td className="p-2 font-medium text-foreground">{row.factor}</td>
									<td className="p-2">
										<p>{row.behavior}</p>
										<p className="mt-1 text-muted-foreground/90">{row.reason}</p>
									</td>
									<td className="p-2 whitespace-nowrap text-foreground">{row.impact}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>

			<section className="space-y-1.5">
				<h3 className="font-medium text-foreground">5. Opt-In Usage Switches (Off by Default)</h3>
				<ul className="list-disc space-y-1 pl-4">
					{OPT_IN_FACTORS.map((item) => (
						<li key={item.name}>
							<strong className="font-medium text-foreground">{item.name} ({item.tier}):</strong> {item.detail}
						</li>
					))}
				</ul>
			</section>

			<section className="space-y-1">
				<h3 className="font-medium text-foreground">6. Zero-ToS-Risk Alternative</h3>
				<p>
					If you need strict compliance guarantees for LearnHarness’s external Pi loop, rely on background jobs/graph extraction/plugins,
					or have already used your one-time Antigravity appeal, use a standard{" "}
					<strong className="font-medium text-foreground">Gemini API key</strong> (Google AI Studio or Vertex AI) in LearnHarness’s
					Google provider instead. The full Markdown reference is also available in the repository at{" "}
					<code className="font-mono text-foreground">docs/antigravity-tos-risks.md</code>.
				</p>
			</section>
		</div>
	);
}
