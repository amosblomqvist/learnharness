"use client";

import { useContext, useState } from "react";
import { ChatActionsContext } from "@/components/chat";
import { SessionConclusionActions } from "@/components/session-conclusion-actions";

export function SessionCompleteCard({ part }: { part: { input?: unknown; output?: unknown; state?: unknown } }) {
	const actions = useContext(ChatActionsContext);
	const [error, setError] = useState<string>();
	const [reopening, setReopening] = useState(false);
	const output = part.output as { ok?: boolean; error?: string } | undefined;
	if (part.state !== "output-available" || output?.ok !== true) {
		return (
			<p className="my-2 text-xs text-muted-foreground">
				{output?.error ?? (part.state === "output-error" ? "Session conclusion failed." : "Concluding the session…")}
			</p>
		);
	}
	const summary = (part.input as { summary?: unknown } | undefined)?.summary;
	return (
		<div data-testid="session-complete-card" className="my-3 rounded-xl border bg-card/60 p-3">
			<p className="text-sm font-medium">Session complete</p>
			{typeof summary === "string" && <p className="mt-1 text-sm text-muted-foreground">{summary}</p>}
			{actions && (
				<SessionConclusionActions
					concluded
					disabled={reopening}
					onReopen={() => {
						setReopening(true);
						setError(undefined);
						void fetch(`/api/chats/${encodeURIComponent(actions.chatId)}/conclude`, { method: "DELETE" })
							.then(async (response) => {
								if (!response.ok) throw new Error((await response.json()).error);
								await actions.syncFromServer();
							})
							.catch((e) => setError(String(e)))
							.finally(() => setReopening(false));
					}}
				/>
			)}
			{error && (
				<p role="alert" className="mt-1 text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}
