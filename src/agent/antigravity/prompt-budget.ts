// The CLI can clip a USER_REQUEST at 192,000 bytes independently of the model window.
// Leave 1 KiB for the CLI's request framing.
export const ANTIGRAVITY_MAX_PROMPT_BYTES = 192_000 - 1_024;
