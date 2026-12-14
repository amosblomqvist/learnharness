/// <reference types="vite/client" />
// An opaque-origin srcdoc cannot inherit the parent's @font-face rules.
// Load only when a learner opens a custom experience.
import sans from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline";
import mono from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?inline";

export const fonts = { "Geist Variable": sans, "Geist Mono Variable": mono };
