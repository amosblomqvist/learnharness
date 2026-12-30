/** One browser upload: file bytes plus a bounded allowance for multipart metadata. */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENT_BODY_BYTES = 101 * 1024 * 1024;
export const MAX_ATTACHMENT_FILES = 500;
export const ATTACHMENT_TOO_BIG = "Too big. Max 100 MB at a time.";
export const ATTACHMENT_TOO_MANY = `Too many files. Max ${MAX_ATTACHMENT_FILES} at a time.`;
