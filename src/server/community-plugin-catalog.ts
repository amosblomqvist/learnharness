import { COMMUNITY_FEED_LIMIT, COMMUNITY_FEED_URL, COMMUNITY_README_IMAGE_LIMIT, COMMUNITY_README_LIMIT, COMMUNITY_README_MARKDOWN_LIMIT, COMMUNITY_ZIP_LIMIT, communityReadmeAsset, communityRepositoryFile, communityReleaseAsset, compareCommunityVersions, compatibleCommunityRelease, isCommunityReadmeImagePath, parseCommunityFeed, parseCommunityReadme, REPOSITORY_PATTERN, SHA256_PATTERN, type CommunityListing, type CommunityOffer, type CommunityRelease } from "../core/community-catalog.ts";
import { PLUGIN_API_VERSION, PLUGIN_ID_PATTERN } from "../core/plugins.ts";
import { PluginHostError } from "./plugin-host.ts";
import { CommunityPackageChecksumError, verifyCommunityPluginPackage } from "./community-plugin-package.ts";
import { communityReadmeImageMime } from "./community-readme-image.ts";
import { communityReadmeReferences } from "./community-readme-references.ts";
import { catalogUpdateId } from "./community-plugin-updates.ts";
import { serverLocale, serverTranslate } from "./i18n";
import type { PluginUpdateSettings } from "../core/plugin-update-settings.ts";

type Host = ReturnType<typeof import("./plugin-host.ts").createPluginHost>;
const noStore = { "Cache-Control": "no-store" };
const redirectCodes = new Set([301, 302, 303, 307, 308]);
const cdnHosts = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
async function boundedBytes(fetcher: typeof fetch, url: string, limit: number, signal: AbortSignal, asset = false): Promise<Buffer> {
	let target = new URL(url);
	for (let hops = 0; hops <= 3; hops++) {
		const response = await fetcher(target.href, { cache: "no-store", redirect: "manual", credentials: "omit", signal });
		if (redirectCodes.has(response.status)) {
			void response.body?.cancel().catch(() => {});
			const location = response.headers.get("Location");
			if (!asset || !location) throw new Error("Unexpected redirect");
			target = new URL(location, target);
			if (target.protocol !== "https:" || target.port || target.username || target.password || !cdnHosts.has(target.hostname)) throw new Error("Unexpected release asset host");
			continue;
		}
		if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > limit) {
			void response.body?.cancel().catch(() => {});
			throw new Error("Download failed or exceeds the size limit");
		}
		const reader = response.body.getReader(), chunks: Uint8Array[] = [];
		let total = 0;
		try {
			while (true) {
				const next = await reader.read();
				if (next.done) break;
				if ((total += next.value.byteLength) > limit) throw new Error("Download exceeds the size limit");
				chunks.push(next.value);
			}
			return Buffer.concat(chunks, total);
		} finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
	}
	throw new Error("Too many release redirects");
}

export function createCommunityPluginCatalog(deps: { fetch?: typeof fetch; getHost(): Promise<Host>; appVersion: string; coreIds: readonly string[] }) {
	const fetcher = deps.fetch ?? fetch;
	async function feed(signal: AbortSignal) {
		try {
			const bytes = await boundedBytes(fetcher, COMMUNITY_FEED_URL, COMMUNITY_FEED_LIMIT, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
			return parseCommunityFeed(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), deps.coreIds);
		} catch { throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginCatalogErrors.catalogUnavailableGeneric")); }
	}
	const releaseFor = (listing: CommunityListing) => compatibleCommunityRelease(listing, deps.appVersion, PLUGIN_API_VERSION);
	async function selectedDocumentation(id: string, request: Request) {
		const sha256 = new URL(request.url).searchParams.get("sha256");
		if (id.length > 80 || !PLUGIN_ID_PATTERN.test(id) || !sha256 || !SHA256_PATTERN.test(sha256)) throw new PluginHostError(400, "Invalid README request");
		const host = await deps.getHost();
		if (!host.communityEnabled()) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.communityOff"));
		const listing = (await feed(request.signal)).plugins.find(plugin => plugin.id === id);
		const release = listing ? releaseFor(listing) : null;
		if (!listing || !release || release.sha256 !== sha256) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.releaseGoneRefresh"));
		return { listing, release };
	}
	// A small immutable-commit cache avoids parsing/fetching the README again
	// for every image. Route bundles or a restarted server can rebuild it from
	// the same verified offer; no permission rests on the browser's image list.
	const imageSets = new Map<string, string[]>();
	function documentationKey(listing: CommunityListing, release: CommunityRelease) {
		return JSON.stringify([listing.repository, release.readme?.commit, release.readme?.path]);
	}
	async function pinnedDocumentation(listing: CommunityListing, release: CommunityRelease, signal: AbortSignal) {
		const source = release.readme!;
		const bytes = await boundedBytes(fetcher, communityRepositoryFile(listing.repository, source.commit, source.path), COMMUNITY_README_MARKDOWN_LIMIT, signal);
		const markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const images = communityReadmeReferences(listing.repository, source, markdown);
		const key = documentationKey(listing, release);
		imageSets.delete(key); imageSets.set(key, images);
		if (imageSets.size > 32) imageSets.delete(imageSets.keys().next().value!);
		return { repository: listing.repository, ...source, markdown, images };
	}
	async function download(listing: CommunityListing, release: CommunityRelease, signal: AbortSignal) {
		try {
			signal.throwIfAborted();
			return await boundedBytes(fetcher, communityReleaseAsset(listing, release), COMMUNITY_ZIP_LIMIT, AbortSignal.any([signal, AbortSignal.timeout(45_000)]), true);
		} catch { throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginCatalogErrors.zipDownloadFailed")); }
	}
	async function build(listing: CommunityListing, release: CommunityRelease, signal: AbortSignal) {
		const zip = await download(listing, release, signal);
		try {
			return verifyCommunityPluginPackage(zip, { expectedId: listing.id, expectedVersion: release.version, expectedApiVersion: release.apiVersion,
				expectedMinAppVersion: release.minAppVersion, expectedSha256: release.sha256, appVersion: deps.appVersion }).files;
		} catch (error) {
			if (error instanceof CommunityPackageChecksumError) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.checksumComposite", { detail: error.message }));
			throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.installPackageFailed", { detail: error instanceof Error ? error.message : "invalid ZIP" }));
		}
	}
	const json = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });
	const handle = async (fn: () => Promise<Response>) => {
		try { return await fn(); }
		catch (error) {
			// Host may come from another Next route bundle.
			if (error && typeof error === "object" && Reflect.get(error, Symbol.for("learnharness.plugin-host-error"))) {
				const expected = error as PluginHostError;
				return json({ error: expected.message }, expected.status);
			}
			return json({ error: serverTranslate(serverLocale(), "pluginCatalogErrors.requestFailedFallback") }, 500);
		}
	};
	return {
		readFeed: feed,
		downloadUpdate: download,
		setAutomaticUpdates: (id: string, request: Request) => handle(async () => {
			let selection: unknown;
			try { selection = await request.json(); } catch { throw new PluginHostError(400, "Invalid automatic update preference"); }
			const enabled = selection && typeof selection === "object" ? Reflect.get(selection, "automaticUpdates") : undefined;
			if (!catalogUpdateId(id) || typeof enabled !== "boolean") throw new PluginHostError(400, "Invalid automatic update preference");
			await (await deps.getHost()).setAutomaticUpdates(id, enabled);
			return json({ automaticUpdates: enabled });
		}),
		updateSettings: (id: string, request: Request) => handle(async () => {
			if (!PLUGIN_ID_PATTERN.test(id)) throw new PluginHostError(400, "Invalid plugin ID");
			const host = await deps.getHost();
			const initial = host.catalogUpdateSettings(id);
			if (initial.source !== "catalog" || initial.checking || initial.staging) return json(initial);
			const signal = AbortSignal.any([request.signal, host.updateGeneration()]);
			let catalog;
			try { catalog = await feed(signal); } catch { /* Status may still show the locally staged update. */ }
			if (signal.aborted) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.updateCheckCancelled"));
			const view: PluginUpdateSettings = host.catalogUpdateSettings(id);
			if (view.source !== "catalog" || view.checking || view.staging) return json(view);
			const listing = catalog?.plugins.find(plugin => plugin.id === id && plugin.repository === view.repository);
			const release = listing && releaseFor(listing);
			if (!catalog) view.catalog = "unavailable";
			else if (!release) view.catalog = "no-compatible-release";
			else if (compareCommunityVersions(release.version, view.version!) > 0) view.offer = { sha256: release.sha256, version: release.version };
			else view.catalog = "up-to-date";
			return json(view);
		}),
		stageUpdate: (id: string, request: Request) => handle(async () => {
			let selection: unknown;
			try { selection = await request.json(); } catch { throw new PluginHostError(400, "Invalid update request"); }
			const sha256 = selection && typeof selection === "object" ? Reflect.get(selection, "sha256") : undefined;
			if (!catalogUpdateId(id) || typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)) throw new PluginHostError(400, "Invalid update request");
			const host = await deps.getHost();
			await host.stageCatalogUpdate(id, sha256, request.signal, async (installed, signal) => {
				const { plugins } = await feed(signal);
				const listing = plugins.find(plugin => plugin.id === id && plugin.repository === installed.repository);
				const release = listing && releaseFor(listing);
				if (!listing || !release || release.sha256 !== sha256 || compareCommunityVersions(release.version, installed.version) <= 0) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.exactUpdateGoneCheckSettings"));
				const zip = await download(listing, release, signal);
				return { listing, release, zip };
			});
			return json({ ok: true });
		}),
		list: (request: Request) => handle(async () => {
			const host = await deps.getHost();
			if (!host.communityEnabled()) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.turnOnFirst"));
			const { plugins } = await feed(request.signal);
			const offers: CommunityOffer[] = plugins.map(listing => {
				const release = releaseFor(listing);
				return { listing, release, action: release ? host.catalogAction(listing, release) : null, uninstallable: host.catalogUninstallable(listing.id, listing.repository) };
			});
			return json({ offers });
		}),
		readme: (id: string, request: Request) => handle(async () => {
			const { listing, release } = await selectedDocumentation(id, request);
			try {
				const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
				if (release.readme) return json(await pinnedDocumentation(listing, release, signal));
				// Transitional feeds may still supply the original website snapshot.
				const bytes = await boundedBytes(fetcher, communityReadmeAsset(id, release.sha256), COMMUNITY_README_LIMIT, signal);
				const snapshot = parseCommunityReadme(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
				if (snapshot.repository !== listing.repository) throw new Error("README source does not match catalog");
				return json(snapshot);
			} catch { throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginCatalogErrors.readmeUnavailable")); }
		}),
		readmeImage: (id: string, request: Request) => handle(async () => {
			const params = new URL(request.url).searchParams;
			const path = params.get("path");
			if (!isCommunityReadmeImagePath(path)) throw new PluginHostError(400, "Invalid README image path");
			const { listing, release } = await selectedDocumentation(id, request);
			if (!release.readme) throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginCatalogErrors.noPinnedImages"));
			if (params.get("repository") !== listing.repository || params.get("commit") !== release.readme.commit || params.get("readmePath") !== release.readme.path) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.readmeChanged"));
			try {
				const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
				const images = imageSets.get(documentationKey(listing, release)) ?? (await pinnedDocumentation(listing, release, signal)).images;
				if (!images.includes(path)) throw new Error("Image is not referenced by the pinned README");
				const bytes = await boundedBytes(fetcher, communityRepositoryFile(listing.repository, release.readme.commit, path), COMMUNITY_README_IMAGE_LIMIT, signal);
				const mime = communityReadmeImageMime(path, bytes);
				if (!mime) throw new Error("Invalid or oversized raster image");
				return new Response(new Uint8Array(bytes), { headers: { ...noStore, "Content-Type": mime, "X-Content-Type-Options": "nosniff" } });
			} catch { throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginCatalogErrors.readmeImageUnavailable")); }
		}),
		install: (id: string, request: Request) => handle(async () => {
			let selection: unknown;
			try { selection = await request.json(); } catch { throw new PluginHostError(400, "Invalid install request"); }
			const sha256 = selection && typeof selection === "object" ? Reflect.get(selection, "sha256") : undefined;
			const action = selection && typeof selection === "object" ? Reflect.get(selection, "action") : undefined;
			if (id.length > 80 || !PLUGIN_ID_PATTERN.test(id) || typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256) || (action !== "Install" && action !== "Update")) throw new PluginHostError(400, "Invalid install request");
			const host = await deps.getHost();
			if (!host.communityEnabled()) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.communityOff"));
			const recoveryFailure = host.catalogRecoveryIssue(id);
			if (recoveryFailure) throw new PluginHostError(409, recoveryFailure);
			const listing = (await feed(request.signal)).plugins.find(plugin => plugin.id === id);
			const release = listing ? releaseFor(listing) : null;
			if (!listing || !release || release.sha256 !== sha256) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.releaseGoneChooseAgain"));
			if (host.catalogAction(listing, release) !== action) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.cannotInstallOrUpdate"));
			const files = await build(listing, release, request.signal);
			if (request.signal.aborted) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginCatalogErrors.installationCancelled"));
			const restartRequired = await host.installFromCatalog(listing, release, action, files, request.signal);
			return json({ restartRequired });
		}),
		uninstall: (id: string, request: Request) => handle(async () => {
			let selection: unknown;
			try { selection = await request.json(); } catch { throw new PluginHostError(400, "Invalid uninstall request"); }
			const revision = selection && typeof selection === "object" ? Reflect.get(selection, "revision") : undefined;
			const repository = selection && typeof selection === "object" ? Reflect.get(selection, "repository") : undefined;
			if (id.length > 80 || !PLUGIN_ID_PATTERN.test(id) || typeof revision !== "string" || !SHA256_PATTERN.test(revision) || typeof repository !== "string" || !REPOSITORY_PATTERN.test(repository)) throw new PluginHostError(400, "Invalid uninstall request");
			// Removal is a local operation. It never depends on a remote listing
			// still existing, and can only touch the selected attested build.
			await (await deps.getHost()).uninstallFromCatalog(id, repository, revision, request.signal);
			return json({ ok: true });
		}),
	};
}
