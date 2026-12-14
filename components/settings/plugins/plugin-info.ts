import type { FrontendPlugin } from "@/components/plugin-manager";

type Info = FrontendPlugin["info"];

export const pluginName = (info: Info) => info.manifest?.name ?? info.id;

/** "v1.0.0 · Author", omitting whichever part is missing. */
export const pluginMeta = (info: Info) => [info.manifest?.version ? `v${info.manifest.version}` : null, info.manifest?.author || null].filter(Boolean).join(" · ");
