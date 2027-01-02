import type { PluginButtonProps, PluginDialogProps, PluginFrontendContext, PluginSelectProps, PluginSettingsSchema, PluginWidgetHandle } from "learnharness-plugin-api";
import type { TabletLink } from "./tablet-link.ts";
import { MAX_TABLET_PORT, MIN_TABLET_PORT, portError, type TabletPairing, type TabletStatus } from "./tablet-protocol.ts";
import { drawQr } from "./tablet-qr.ts";

/** `parent` may be a stand-in in tests, so elements come from its own document. */
function add(parent: HTMLElement, tag: string, className: string, content = ""): HTMLElement {
  const node = parent.ownerDocument.createElement(tag); node.className = className; node.textContent = content; parent.append(node); return node;
}
/** One label, one hint, one control: the shape of the host's own settings rows. */
function row(parent: HTMLElement, label: string, hint = ""): { root: HTMLElement; hint: HTMLElement; control: HTMLElement } {
  const root = add(parent, "div", "drawing-pad-row"), words = add(root, "span", "drawing-pad-row-text");
  add(words, "span", "drawing-pad-row-label", label);
  return { root, hint: add(words, "span", "drawing-pad-row-hint", hint), control: add(root, "span", "drawing-pad-row-control") };
}
const seen = (time: number) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  return `Last seen ${minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} d ago`}`;
};
const summary = (status: TabletStatus | undefined) => !status ? "Unavailable" : status.error ? "Needs attention" : !status.enabled ? "Off"
  : status.devices.some(device => device.connected) ? "On, tablet connected" : status.devices.length ? "On, waiting for the tablet" : "On, no tablet paired";

/** Settings → Drawing Pad: one row that says how things stand and opens the setup dialog. */
export function mountTabletRow(container: HTMLElement, ctx: PluginFrontendContext, link: TabletLink, signal: AbortSignal): void {
  let dialog: PluginWidgetHandle<PluginDialogProps> | undefined;
  const words = (status: TabletStatus | undefined) => `Write on the pad from an iPad, Android or other tablet. ${summary(status)}.`;
  const { hint, control } = row(container, "Tablet", words(link.status));
  ctx.ui.mountButton(control, { label: "Set up", title: "Set up a tablet", variant: "outline", size: "sm", onClick() {
    dialog?.dispose();
    dialog = ctx.ui.openDialog({ title: "Tablet setup", content: (body, bodySignal) => mountTabletSetup(body, ctx, link, bodySignal), onClose() { dialog = undefined; } }, { signal });
  } }, { signal });
  signal.addEventListener("abort", link.subscribe(status => { hint.textContent = words(status); }), { once: true });
}

/** The setup dialog: switch, pairing code, paired tablets, port. */
export function mountTabletSetup(container: HTMLElement, ctx: PluginFrontendContext, link: TabletLink, signal: AbortSignal): void {
  const root = add(container, "div", "drawing-pad-tablet");
  add(root, "h2", "drawing-pad-tablet-title", "Tablet setup");
  const toggleSlot = add(root, "div", "");
  const problem = add(root, "p", "drawing-pad-tablet-error"); problem.setAttribute("role", "alert");
  const group = (label: string) => { const node = add(root, "section", "drawing-pad-tablet-group"); add(node, "h3", "drawing-pad-tablet-label", label); return node; };

  const connect = group("Connect a tablet"), pair = add(connect, "div", "drawing-pad-tablet-pair");
  const canvas = add(pair, "canvas", "drawing-pad-tablet-qr") as HTMLCanvasElement;
  canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", "Pairing QR code");
  const guide = add(pair, "div", "drawing-pad-tablet-steps"), steps = add(guide, "ol", "");
  for (const step of ["Join the same network as this computer.", "Scan the code and open the link.", "Open Draw here and write on the tablet."]) add(steps, "li", "", step);
  add(guide, "p", "drawing-pad-row-hint", "Each code works once. Add the page to the tablet’s home screen to keep it.");
  const addressRow = row(connect, "Address", "If the link does not open, choose another and scan again.");
  const waiting = add(connect, "p", "drawing-pad-row-hint");

  const paired = group("Paired tablets"), devices = add(paired, "div", "");
  const advanced = add(root, "section", "drawing-pad-tablet-group");

  let pairing: TabletPairing | undefined, asking = false, chosen = "", renewal: ReturnType<typeof setTimeout> | undefined, count = -1, listed = "";
  let address: PluginWidgetHandle<PluginSelectProps> | undefined, removers: PluginWidgetHandle<PluginButtonProps>[] = [];
  let failure = "";
  const fail = (error: unknown) => { if (signal.aborted) return; failure = error instanceof Error ? error.message : String(error); update(link.status); };
  const change = async (value: { enabled?: boolean; port?: number }) => { failure = ""; await ctx.call("tablet-set", value); };
  const toggleRows = (status: TabletStatus | undefined): PluginSettingsSchema => ({ rows: [{ key: "tablet-enabled", type: "toggle", label: "Draw from a tablet",
    description: "Paired tablets on your network can write on the open pad. Not encrypted, so use a network you trust.",
    value: !!status?.enabled, disabled: !status, onChange: enabled => change({ enabled }) }] });
  const portRows = (status: TabletStatus | undefined): PluginSettingsSchema => ({ rows: [{ key: "tablet-port", type: "number", label: "Port",
    description: "After a change, tablets need to pair again.",
    value: status?.port ?? MIN_TABLET_PORT, min: MIN_TABLET_PORT, max: MAX_TABLET_PORT, validate: portError, onChange: port => change({ port }) }] });
  const toggle = ctx.ui.mountSettingsRows(toggleSlot, toggleRows(link.status), { signal });
  // Folded away: hardly anyone needs it, and the host would focus its field on opening.
  let port: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  const disclosure = ctx.ui.mountDisclosure(advanced, { label: "Advanced", expanded: false, onChange: expanded => disclosure.update({ expanded }),
    content(body, bodySignal) {
      port = ctx.ui.mountSettingsRows(body, portRows(link.status), { signal: bodySignal });
      bodySignal.addEventListener("abort", () => { port = undefined; }, { once: true });
    } }, { signal });

  function askForCode(): void {
    if (asking) return;
    asking = true;
    void (async () => {
      try { pairing = await ctx.call("tablet-pair") as TabletPairing; }
      catch (error) { pairing = undefined; fail(error); return; }
      finally { asking = false; }
      if (signal.aborted) return;
      clearTimeout(renewal);
      renewal = setTimeout(() => { pairing = undefined; update(link.status); }, Math.max(1000, pairing.expiresAt - Date.now() - 5000));
      update(link.status);
    })();
  }
  function showCode(): void {
    const urls = pairing?.urls ?? [], shown = urls.find(entry => new URL(entry.url).hostname === chosen) ?? urls[0];
    pair.hidden = addressRow.root.hidden = !shown;
    waiting.hidden = !!shown;
    waiting.textContent = pairing ? "No network address found. Connect this computer to a network, then open this again." : "Preparing a code…";
    if (!shown) return;
    drawQr(canvas, shown.url, 168);
    const props = { label: "Address", value: new URL(shown.url).hostname, options: urls.map(entry => { const host = new URL(entry.url).hostname; return { value: host, label: entry.label === "Tailscale" ? `${host} (Tailscale)` : host }; }),
      onChange: (host: string) => { chosen = host; showCode(); } };
    if (address) address.update(props); else address = ctx.ui.mountSelect(addressRow.control, props, { signal });
  }
  function showDevices(status: TabletStatus): void {
    const key = JSON.stringify(status.devices);
    if (key === listed) return;
    listed = key;
    for (const remover of removers) remover.dispose();
    removers = []; devices.replaceChildren();
    for (const device of status.devices) {
      const { control } = row(devices, device.name, device.connected ? "Connected" : seen(device.lastSeen));
      removers.push(ctx.ui.mountButton(control, { label: "Remove", title: `Remove ${device.name}`, variant: "outline", size: "sm",
        onClick: () => { void ctx.call("tablet-revoke", { id: device.id }).catch(fail); } }, { signal }));
    }
  }
  function update(status: TabletStatus | undefined): void {
    if (signal.aborted) return;
    toggle.update(toggleRows(status)); port?.update(portRows(status));
    problem.textContent = failure || status?.error || ""; problem.hidden = !problem.textContent;
    const on = !!status?.enabled && status.listening;
    connect.hidden = !on; advanced.hidden = !status?.enabled; paired.hidden = !status?.devices.length;
    // A stopped listener forgets its codes, and a tablet that just paired used up the one on screen.
    if (!on || (count >= 0 && status.devices.length > count)) pairing = undefined;
    count = status?.devices.length ?? -1;
    if (status) showDevices(status);
    if (!on) return;
    showCode();
    if (!pairing && !failure) askForCode();
  }
  const unsubscribe = link.subscribe(update);
  signal.addEventListener("abort", () => { unsubscribe(); clearTimeout(renewal); }, { once: true });
  update(link.status);
  void link.refresh().catch(fail);
}
