import type { CatalogProvider, ModelCatalogRefreshResponse, ModelCatalogResponse } from "./models.ts";

/** App HTTP picker response; discovery errors are UI-only, not plugin inference metadata. */
export interface ModelCatalogHttpResponse extends ModelCatalogResponse {
	providers: (CatalogProvider & { catalogError?: string })[];
	/** Dedicated native metadata discovery is not part of the shared GET. */
	antigravityDiscoveryNeeded?: true;
	codexDiscoveryNeeded?: true;
}

export interface ModelCatalogHttpRefreshResponse extends ModelCatalogRefreshResponse {
	catalog: ModelCatalogHttpResponse;
}
