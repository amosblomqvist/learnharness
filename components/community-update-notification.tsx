"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { communityReleasePage, isCommunityUpdate, type CommunityOffer, type CommunityRelease } from "@/src/core";
import { usePlugins } from "@/components/plugins";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Button } from "@/components/ui/button";

type UpdateOffer = CommunityOffer & { release: CommunityRelease };

export function CommunityUpdateNotification() {
	const { manager, snapshot } = usePlugins();
	const { open } = useSettingsDialog();
	const [offers, setOffers] = useState<CommunityOffer[]>([]);
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
	const [requested, setRequested] = useState<UpdateOffer>();
	const eligible = !snapshot.loading && snapshot.communityEnabled && !snapshot.communityChanging &&
		snapshot.plugins.some(({ info }) => info.origin === "community" && info.repository);
	useEffect(() => {
		if (!eligible) return;
		const load = new AbortController();
		void fetch("/api/plugin-catalog", { signal: load.signal }).then(async response => {
			if (!response.ok) return [];
			return (await response.json() as { offers: CommunityOffer[] }).offers;
		}).then(offers => {
			if (!load.signal.aborted) setOffers(offers);
		}).catch(() => {});
		return () => load.abort();
	}, [eligible]);
	if (!eligible) return null;

	const available = offers.find((offer): offer is UpdateOffer => {
		const plugin = snapshot.plugins.find(({ info }) => info.id === offer.listing.id);
		return !!plugin && isCommunityUpdate(plugin.info, offer) && !dismissed.has(offer.release.sha256);
	});
	const operation = snapshot.catalogOperation;
	const offer = requested ?? available;
	if (!offer) return null;
	const plugin = snapshot.plugins.find(({ info }) => info.id === offer.listing.id);
	const completed = requested && operation?.id === offer.listing.id && operation.phase === "success";
	const status = requested && operation?.id === offer.listing.id ? operation : undefined;
	const pending = status?.phase === "pending";
	const canUpdate = plugin && !plugin.info.enabled && !plugin.info.restartRequired && offer.action === "Update";
	const dismiss = () => {
		setDismissed(previous => new Set(previous).add(offer.release.sha256));
		setRequested(undefined);
	};
	return <div data-testid="community-update-notification" className="lh-no-drag fixed top-[calc(1rem+env(titlebar-area-height,0px))] right-4 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg">
		<div className="flex items-start justify-between gap-2">
			<div className="min-w-0 break-words text-sm font-semibold" role="status">{completed ? status?.message : `${offer.listing.name} ${offer.release.version} is available`}</div>
			<Button type="button" variant="ghost" size="icon-xs" aria-label="Dismiss plugin update notification" onClick={dismiss}><X aria-hidden="true" /></Button>
		</div>
		{!completed && <>
			<ReleasePreview key={offer.release.sha256} offer={offer} />
			{plugin?.info.enabled && <p className="mt-1 text-xs text-muted-foreground">Disable the plugin in Settings to update it.</p>}
			{status?.phase === "error" && <p className="mt-1 text-xs text-destructive" role="alert">{status.message}</p>}
			<div className="mt-2 flex flex-wrap items-center gap-2">
				{canUpdate ? <Button type="button" size="sm" disabled={!manager || plugin.busy || operation?.phase === "pending"} onClick={() => {
					setRequested(offer);
					void manager?.installFromCatalog(offer);
				}}>{pending ? "Updating…" : "Update"}</Button> : <Button type="button" size="sm" onClick={() => { dismiss(); open("plugins"); }}>Open plugin settings</Button>}
				<a className="text-xs text-muted-foreground underline-offset-2 hover:underline" href={communityReleasePage(offer.listing, offer.release)} target="_blank" rel="noreferrer">Release notes</a>
			</div>
		</>}
	</div>;
}

function ReleasePreview({ offer }: { offer: UpdateOffer }) {
	const { id, description } = offer.listing;
	const { sha256 } = offer.release;
	const [notes, setNotes] = useState("");
	useEffect(() => {
		const load = new AbortController();
		const query = new URLSearchParams({ sha256, notes: "1" });
		void fetch(`/api/plugin-catalog/${encodeURIComponent(id)}?${query}`, { signal: load.signal }).then(async response => {
			if (!response.ok) return;
			const { notes } = await response.json() as { notes: string };
			if (!load.signal.aborted) setNotes(notes);
		}).catch(() => {});
		return () => load.abort();
	}, [id, sha256]);
	return <p className="mt-1 line-clamp-3 whitespace-pre-line break-words font-prose text-sm text-muted-foreground">{notes || description}</p>;
}
