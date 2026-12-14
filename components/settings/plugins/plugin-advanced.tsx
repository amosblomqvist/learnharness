"use client";

import { ChevronRight } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import { Button } from "@/components/ui/button";
import { SettingsGroup, SettingsRow, Toggle } from "../controls";
import { CatalogOperationStatus } from "./catalog";
import { PluginRepositoriesSection } from "./plugin-repositories";
import { PluginsError, RestrictedModeRetry, useRestrictedMode, useTurnOnCommunityPlugins } from "./plugin-trust";

/** The Advanced view of the Plugins page: community plugins, repositories, authoring and manual installation. The breadcrumb is its visible heading. */
export function PluginAdvanced() {
	const { snapshot } = usePlugins();
	const { allowed, canAct, setEnabled } = useRestrictedMode();
	const turnOn = useTurnOnCommunityPlugins();
	return <section data-testid="section-plugins-advanced" className="px-6 py-5">
		<h2 tabIndex={-1} className="sr-only">Advanced</h2>
		<div className="flex flex-col gap-3">
			<PluginsError />
			<div>
				<SettingsRow label="Community plugins" hint="Run plugins made by third parties. They aren't sandboxed.">
					<Toggle label="Community plugins" checked={allowed} disabled={!canAct} onChange={next => next ? turnOn.request() : setEnabled(false)} />
				</SettingsRow>
				<RestrictedModeRetry className="mt-2 space-y-2 text-xs text-destructive" />
				{(!allowed || snapshot.communityChanging) && snapshot.catalogOperation?.phase !== "success" && <CatalogOperationStatus operation={snapshot.catalogOperation} />}
			</div>
			{turnOn.dialog}
			<PluginRepositoriesSection />
			<SettingsGroup label="Build a plugin" testid="plugin-authoring-help">
				<SettingsRow label="Authoring skill" hint="Build your own plugin with your coding agent.">
					<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download</a></Button>
				</SettingsRow>
				{allowed && <details data-testid="plugin-install-help" className="group font-prose text-sm text-muted-foreground">
					<summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="size-3 transition-transform group-open:rotate-90" /> Manual installation</summary>
					<ol className="mt-2 list-decimal space-y-2 pl-5">
						<li>Choose ⋯ → Open plugins folder on desktop, or find <code>plugins/</code> inside your LearnHarness data folder.</li>
						<li>Copy or clone the plugin into a folder named for its plugin ID. A prebuilt plugin contains <code>dist/manifest.json</code>; follow the project’s build instructions if it doesn’t.</li>
						<li>Choose ⋯ → Refresh plugins, then turn on the plugin if you trust it.</li>
						<li>Restart LearnHarness after changing loaded code. Preserve the plugin’s <code>data/</code> when updating.</li>
					</ol>
				</details>}
			</SettingsGroup>
		</div>
	</section>;
}
