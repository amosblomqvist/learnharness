import { panelIdentityKey, type PanelIdentity } from "./right-panel-layout";

/** A learner's last Pin/Unpin, independent of any page's open windows. Like
 * Side Questions, this preference lives in browser storage, not app layout. */
export function dockPreference(document: Document, identity: PanelIdentity) {
	const key = `lh:page-widget-dock:${panelIdentityKey(identity)}`;
	return {
		prefersDocked() {
			try { return document.defaultView?.localStorage.getItem(key) === "docked"; }
			catch { return false; }
		},
		remember(docked: boolean) {
			try { document.defaultView?.localStorage.setItem(key, docked ? "docked" : "undocked"); }
			catch { /* Storage unavailable. */ }
		},
	};
}
