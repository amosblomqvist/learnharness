const icon = (paths: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
// Lucide icons (ISC; see THIRD-PARTY.md). pencil-line matches the manifest icon.
export const PEN = icon('<path d="M13 21h8"/><path d="m15 5 4 4"/><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>');
export const ERASER = icon('<path d="m4 13 9-9a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-9 9H7l-3-3a3 3 0 0 1 0-4Z"/><path d="m9 8 7 7M11 20h10"/>');
export const HAND = icon('<path d="M8 13V5a2 2 0 0 1 4 0v7M12 11V3a2 2 0 0 1 4 0v9M16 11V5a2 2 0 0 1 4 0v10c0 4-3 7-7 7h-1c-2 0-4-1-5-3l-4-6a2 2 0 0 1 3-2l2 2"/>');
export const UNDO = icon('<path d="M3 10h6M3 10V4M3 10a9 9 0 1 1 2 9"/>');
export const ZOOM_BOX = icon('<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/><path d="m16 16-1.9-1.9"/>');
export const MINUS = icon('<path d="M5 12h14"/>');
export const PLUS = icon('<path d="M5 12h14"/><path d="M12 5v14"/>');
