import { parseHTML } from "linkedom";

// Radix picks its layout effect when it is first imported: without a document
// by then, a tooltip never draws. Import this ahead of any component.
if (!globalThis.document) globalThis.document = parseHTML("<html><body></body></html>").document;
