// Lesson replay budget: agy 1.5.30 on Windows was observed clipping a
// USER_REQUEST around 192,000 bytes. Reserve 1 KiB for native framing.
export const ANTIGRAVITY_MAX_PROMPT_BYTES = 192_000 - 1_024;
