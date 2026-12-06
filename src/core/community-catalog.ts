import type { PluginInfo } from "./plugins.ts";

export const COMMUNITY_FEED_URL = "https://learnharness.ai/community-plugins.json";
export const COMMUNITY_SECURITY_URL = "https://github.com/amosblomqvist/learnharness/security/advisories/new";
export const COMMUNITY_CREDIT_URL = "https://github.com/tn-lorenz/awesome-learnharness";
export const COMMUNITY_FEED_LIMIT = 256 * 1024;
export const COMMUNITY_README_LIMIT = 256 * 1024;
export const COMMUNITY_README_MARKDOWN_LIMIT = 128 * 1024;
export const COMMUNITY_README_IMAGE_LIMIT = 1024 * 1024;
export const COMMUNITY_README_IMAGE_COUNT = 12;
export const COMMUNITY_ZIP_LIMIT = 16 * 1024 * 1024;
export const REPOSITORY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
export const SHA256_PATTERN = /^[a-f0-9]{64}$/;
export interface CommunityReadmeSource { commit: string; path: string }
export interface CommunityRelease {
	version: string;
	apiVersion: number;
	minAppVersion: string;
	publishedAt: string;
	tag: string;
	asset: string;
	sha256: string;
	readme?: CommunityReadmeSource;
}
export interface CommunityListing {
	id: string;
	name: string;
	author: string;
	description: string;
	repository: string;
	releases: CommunityRelease[];
}
export interface CommunityFeed { schemaVersion: 1; plugins: CommunityListing[] }
export type CommunityOffer = { listing: CommunityListing; release: CommunityRelease | null; action: "Install" | "Update" | null; uninstallable: boolean };
export type CommunityReadme = { repository: string; commit: string; path: string; markdown: string; images?: string[] } | { repository: string; commit: string; path: null; markdown: null };

const versionPattern = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const text = (value: unknown, limit: number): value is string => typeof value === "string" && !!value.trim() && value.length <= limit;
const like = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid community catalog object");
	return value as Record<string, unknown>;
}
export function isCommunityRepositoryPath(path: unknown): path is string {
	return typeof path === "string" && path.length <= 1024 && !/\\/.test(path) && ![...path].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) && !path.split("/").some(segment => !segment || segment === "." || segment === "..");
}
function parseReadmeSource(value: unknown): CommunityReadmeSource {
	const { commit, path } = record(value);
	if (!like(commit, /^[a-f0-9]{40}$/) || !isCommunityRepositoryPath(path)) throw new Error("Invalid README source");
	return { commit, path };
}
function published(value: unknown): value is string {
	return like(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().replace(".000Z", "Z") === value;
}
export function parseCommunityFeed(data: unknown, reservedIds: readonly string[] = []): CommunityFeed {
	const feed = record(data);
	if (feed.schemaVersion !== 1 || !Array.isArray(feed.plugins) || feed.plugins.length > 256) throw new Error("Unsupported community catalog");
	const ids = new Set(reservedIds);
	const plugins = feed.plugins.map((value: unknown): CommunityListing => {
		const { id, name, author, description, repository, releases } = record(value);
		if (!like(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/) || id.length > 80 || ids.has(id) || !text(name, 128) || !text(author, 128) || !text(description, 512) || !like(repository, REPOSITORY_PATTERN) || !Array.isArray(releases) || releases.length > 24) throw new Error("Invalid community catalog listing");
		ids.add(id);
		const versions = new Set<string>();
		return { id, name, author, description, repository, releases: releases.map((entry: unknown): CommunityRelease => {
			const { version, apiVersion, minAppVersion, publishedAt, tag, asset, sha256, readme } = record(entry);
			if (!like(version, versionPattern) || versions.has(version) || typeof apiVersion !== "number" || !Number.isSafeInteger(apiVersion) || apiVersion < 1 || !like(minAppVersion, versionPattern) || !published(publishedAt) || (tag !== version && tag !== `v${version}`) || !like(asset, /^[A-Za-z0-9][A-Za-z0-9._-]{0,123}\.zip$/) || !like(sha256, SHA256_PATTERN)) throw new Error("Invalid community release metadata");
			versions.add(version);
			return { version, apiVersion, minAppVersion, publishedAt, tag, asset, sha256, ...(readme === undefined ? {} : { readme: parseReadmeSource(readme) }) };
		}) };
	});
	return { schemaVersion: 1, plugins };
}
export function parseCommunityReadme(data: unknown): CommunityReadme {
	const { repository, commit, path, markdown } = record(data);
	if (!like(repository, REPOSITORY_PATTERN) || !like(commit, /^[a-f0-9]{40}$/)) throw new Error("Invalid README source");
	if (path === null && markdown === null) return { repository, commit, path, markdown };
	if (!isCommunityRepositoryPath(path) || typeof markdown !== "string" || new TextEncoder().encode(markdown).length > COMMUNITY_README_MARKDOWN_LIMIT) throw new Error("Invalid README snapshot");
	return { repository, commit, path, markdown };
}
const encodedPath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export function communityReadmeBase(repository: string, source: CommunityReadmeSource) {
	return `https://github.com/${repository}/blob/${source.commit}/${encodedPath(source.path)}`;
}
export function communityRepositoryFile(repository: string, commit: string, path: string) {
	return `https://raw.githubusercontent.com/${repository}/${commit}/${encodedPath(path)}`;
}
export function isCommunityReadmeImagePath(path: unknown): path is string {
	return isCommunityRepositoryPath(path) && /\.(?:png|jpe?g)$/i.test(path);
}
/** Resolve repository-relative or exact pinned GitHub image URLs; never use a
 * repository-supplied origin, branch, query string or hash as a fetch target. */
export function communityReadmeImagePath(repository: string, readme: CommunityReadmeSource, source: string): string | undefined {
	if (!source || source.length > 2048 || source.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(source)) return;
	try {
		const url = new URL(source, communityReadmeBase(repository, readme));
		if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash) return;
		const prefix = url.hostname === "github.com" ? `/${repository}/blob/${readme.commit}/` : url.hostname === "raw.githubusercontent.com" ? `/${repository}/${readme.commit}/` : null;
		if (!prefix || !url.pathname.startsWith(prefix)) return;
		const parts = url.pathname.slice(prefix.length).split("/").map(decodeURIComponent);
		if (parts.some(part => part.includes("/"))) return;
		const path = parts.join("/");
		if (isCommunityReadmeImagePath(path)) return path;
	} catch { /* Invalid image link: no fetch. */ }
}
export function communityReadmeAsset(id: string, sha256: string) {
	return new URL(`community-plugins/${id}/${sha256}.json`, COMMUNITY_FEED_URL).href;
}
export function compareCommunityVersions(a: string, b: string): number {
	const left = a.split(".").map(Number), right = b.split(".").map(Number);
	return (left[0]! - right[0]!) || (left[1]! - right[1]!) || (left[2]! - right[2]!);
}
export function isCommunityUpdate(info: PluginInfo, offer: CommunityOffer | undefined): offer is CommunityOffer & { release: CommunityRelease } {
	// The catalog checks ownership and the installed file tree even while a plugin is enabled.
	return !!(offer?.release && info.origin === "community" && info.id === offer.listing.id && info.manifest &&
		info.repository === offer.listing.repository && !info.restartRequired &&
		compareCommunityVersions(offer.release.version, info.manifest.version) > 0 &&
		(offer.action === "Update" || (info.enabled && offer.uninstallable)));
}
export function compatibleCommunityRelease(listing: CommunityListing, appVersion: string, apiVersion: number): CommunityRelease | null {
	return listing.releases.filter(release => release.apiVersion === apiVersion && compareCommunityVersions(appVersion, release.minAppVersion) >= 0)
		.sort((a, b) => compareCommunityVersions(b.version, a.version))[0] ?? null;
}
export const communitySource = (repository: string) => `https://github.com/${repository}`;
export function communityReleasePage(listing: CommunityListing, release: CommunityRelease) {
	return `${communitySource(listing.repository)}/releases/tag/${release.tag}`;
}
export function communityReleaseAsset(listing: CommunityListing, release: CommunityRelease) {
	return `${communitySource(listing.repository)}/releases/download/${release.tag}/${release.asset}`;
}
export function communityListingReport({ id, repository }: Pick<CommunityListing, "id" | "repository">) {
	const params = new URLSearchParams({ labels: "community-plugin", title: `Catalog listing: ${id}`, body: `Plugin ID: ${id}\nSource: ${communitySource(repository)}\n\nWhat is wrong with the listing?\n\nFor suspected malicious code or security problems, use private vulnerability reporting instead.` });
	return `https://github.com/amosblomqvist/learnharness/issues/new?${params}`;
}
