export type StructureFilterSessions = Map<string, Readonly<Record<string, boolean>>>;
export const STRUCTURE_FILTERS_KEY: "lh:session-structure-filters";
export const MAX_SESSIONS: number;
export const MAX_BYTES: number;
export function readStructureFilters(raw: unknown): StructureFilterSessions | undefined;
export function writeStructureFilters(sessions: StructureFilterSessions): string;
