"use client";

import { useEffect, useState } from "react";
import { PuzzleIcon, type LucideIcon } from "lucide-react";
import { normalizePluginIcon, type PluginInfo } from "@/src/core";
import { flashcardsIcon } from "@/plugins/flashcards/src/icon.js";

async function loadIcon(name: string): Promise<LucideIcon | undefined> {
	const { dynamicIconImports } = await import("lucide-react/dynamic");
	if (!Object.hasOwn(dynamicIconImports, name)) return;
	const icon = await dynamicIconImports[name as keyof typeof dynamicIconImports]();
	return icon.default;
}

/** A decorative plugin identity glyph. The fallback occupies the same slot. */
export function PluginIcon({ name, className }: { name?: string; className?: string }) {
	const iconName = normalizePluginIcon(name);
	const [resolved, setResolved] = useState<{ name: string; Icon: LucideIcon }>();
	useEffect(() => {
		if (!iconName || iconName === "puzzle") return;
		let active = true;
		void loadIcon(iconName).then(Icon => {
			if (active && Icon) setResolved({ name: iconName, Icon });
		}).catch(() => { /* An icon load must not break plugin chrome. */ });
		return () => { active = false; };
	}, [iconName]);
	const Icon = resolved && resolved.name === iconName ? resolved.Icon : PuzzleIcon;
	return <Icon aria-hidden="true" focusable="false" className={className} />;
}

/** Installed identity in Settings; only app-owned packages can use built-in SVGs. */
export function PluginIdentityIcon({ info, className }: { info: PluginInfo; className: string }) {
	if (info.origin === "core" && info.id === "flashcards") {
		return <span aria-hidden="true" className={`inline-flex items-center justify-center [&>svg]:size-full ${className}`} dangerouslySetInnerHTML={{ __html: flashcardsIcon }} />;
	}
	return <PluginIcon name={info.manifest?.icon} className={className} />;
}
