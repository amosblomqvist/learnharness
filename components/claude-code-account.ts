"use client";
import { useEffect, useState } from "react";
import { CLAUDE_CODE_PLANS, type ClaudeCodeAccount, type ClaudeCodePlan, type ClaudeCodeStatusResponse } from "@/src/core";

const PLAN_NAMES: Record<ClaudeCodePlan, string> = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise" };
const ACCOUNT_SOURCES: readonly string[] = ["plan", "api-key", "api-key-helper", "cloud", "token", "signed-out", "unknown"] satisfies ClaudeCodeAccount["source"][];

export function isClaudeCodeAccount(value: unknown): value is ClaudeCodeAccount {
	if (!value || typeof value !== "object" || !("source" in value)) return false;
	if (value.source === "plan") return "plan" in value && CLAUDE_CODE_PLANS.some((plan) => plan === value.plan);
	return typeof value.source === "string" && ACCOUNT_SOURCES.includes(value.source);
}

/** The Settings line under the version. */
export function claudeCodeAccountLabel(account: ClaudeCodeAccount): string {
	switch (account.source) {
		case "plan": return `Using your Claude plan (${PLAN_NAMES[account.plan]})`;
		case "api-key": return "Using an API key. Usage is billed to that key, not a Claude plan.";
		case "api-key-helper": return "Using a key from your apiKeyHelper script";
		case "cloud": return "Using a cloud provider account";
		case "token": return "Signed in with a token. Can't tell if it's a plan or API billing.";
		case "signed-out": return "Not signed in";
		case "unknown": return "Couldn't determine the account";
	}
}

/** The model menu's billing label and hover text. Only a known plan or key
 * replaces "CLI billing". */
export function claudeCodeBillingLabel(account: ClaudeCodeAccount | null): { label: string; title: string } {
	const label = account?.source === "plan" ? "Claude plan"
		: account?.source === "api-key" || account?.source === "api-key-helper" ? "API key" : "CLI billing";
	return { label, title: account ? claudeCodeAccountLabel(account) : "Billing is determined by your external CLI configuration; LearnHarness does not estimate it." };
}

/** Checks the account each time a menu listing Claude Code models opens, so
 * a sign-in change outside LearnHarness shows up. Null until it answers. */
export function useClaudeCodeAccount(enabled: boolean): ClaudeCodeAccount | null {
	const [account, setAccount] = useState<ClaudeCodeAccount | null>(null);
	useEffect(() => {
		if (!enabled) return;
		const controller = new AbortController();
		void fetch("/api/claude-code", { cache: "no-store", signal: controller.signal, headers: { "x-learnharness-claude-code": "1" } })
			.then(async (response) => {
				if (!response.ok) return;
				const { account: value } = await response.json() as ClaudeCodeStatusResponse;
				if (!controller.signal.aborted && isClaudeCodeAccount(value)) setAccount(value);
			})
			.catch(() => {}); // The menu keeps its neutral label.
		return () => { controller.abort(); setAccount(null); };
	}, [enabled]);
	return account;
}
