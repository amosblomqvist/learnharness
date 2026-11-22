"use client";

import { PassiveMarkdown } from "@/components/passive-markdown";

export function StartupMessageBody({ markdown }: { markdown: string }) {
	return <PassiveMarkdown markdown={markdown} />;
}
