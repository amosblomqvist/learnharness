"use client";

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { SettingsSection } from "./controls.tsx";

export interface MobileStatus {
	available: boolean;
	enabled: boolean;
	port: number | null;
	address: string | null;
	addresses: { name: string; address: string; kind: "tailscale" | "lan" }[];
	devices: { id: string; name: string; pairedAt: number; lastSeenAt: number }[];
	error?: string;
}
export interface MobileDesktopBridge {
	status(): Promise<MobileStatus>;
	start(options?: { address?: string }): Promise<MobileStatus>;
	stop(): Promise<MobileStatus>;
	createPairing(options?: { address?: string }): Promise<{ url: string; expiresAt: number }>;
	revoke(id: string): Promise<MobileStatus>;
	onChange(callback: () => void): () => void;
}

const button = "rounded-sm border border-border px-3 py-2 text-xs hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed";

export function MobileSection() {
	const [status, setStatus] = useState<MobileStatus | null>(null);
	const [address, setAddress] = useState("");
	const [pairing, setPairing] = useState<{ url: string; expiresAt: number } | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const [now, setNow] = useState(Date.now());
	const bridge = typeof window === "undefined" ? undefined : window.lh?.mobile;

	useEffect(() => {
		if (!bridge) return;
		let active = true;
		const refresh = () => void bridge.status().then(next => {
			if (!active) return;
			setStatus(next);
			if (!next.enabled) setPairing(null);
			setAddress(current => current || next.address || next.addresses[0]?.address || "");
		}).catch(e => { if (active) setError(e instanceof Error ? e.message : "Could not read mobile settings."); });
		refresh();
		const off = bridge.onChange(refresh);
		return () => { active = false; off(); };
	}, [bridge]);

	useEffect(() => {
		if (!pairing) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [pairing]);

	async function run(action: () => Promise<void>) {
		setBusy(true); setError(null); setCopied(false);
		try { await action(); }
		catch (e) { setError(e instanceof Error ? e.message : "Could not update mobile connection."); }
		finally { setBusy(false); }
	}
	const expires = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;

	return <SettingsSection title="Mobile" testid="section-mobile">
		<p className="font-prose text-sm text-muted-foreground">Continue your sessions on iPhone. Use the same Wi-Fi, or connect both devices to Tailscale. No extra account needed.</p>
		{!bridge || status?.available === false ? <p role="status" className="text-xs text-muted-foreground">Open the LearnHarness desktop app to connect your phone.</p> : !status ? <p role="status" className="text-xs">Loading mobile settings…</p> : <>
			<div className="flex items-center justify-between gap-3 border-b border-border pb-4">
				<div><p className="font-prose">Allow mobile connections</p><p className="mt-1 text-xs text-muted-foreground">Keep this computer awake and LearnHarness open.</p></div>
				<button type="button" role="switch" aria-checked={status.enabled} aria-label="Allow mobile connections" data-testid="mobile-enable" disabled={busy} className={button} onClick={() => void run(async () => {
					const next = status.enabled ? await bridge.stop() : await bridge.start(address ? { address } : {});
					setStatus(next); setPairing(null);
				})}>{status.enabled ? "On" : "Off"}</button>
			</div>
			{status.enabled && <>
				<label className="mt-2 flex flex-col gap-2 text-xs">Connection
					<select aria-label="Mobile connection address" data-testid="mobile-address" value={address} disabled={busy} className="rounded-sm border border-border bg-background p-2" onChange={e => { setAddress(e.target.value); setPairing(null); }}>
						{status.addresses.map(item => <option key={item.address} value={item.address}>{item.kind === "tailscale" ? "Tailscale" : "Wi-Fi / LAN"} · {item.address}</option>)}
					</select>
				</label>
				{status.addresses.length === 0 && <p role="status" className="text-xs text-muted-foreground">Connect this computer to Wi-Fi or Tailscale, then reopen Mobile settings.</p>}
				<div><button type="button" data-testid="mobile-generate-qr" className={button} disabled={busy || !address} onClick={() => void run(async () => { setNow(Date.now()); setPairing(await bridge.createPairing({ address })); })}>{pairing ? "Generate new QR code" : "Connect an iPhone"}</button></div>
				{pairing && <div className="flex flex-col items-center gap-3 rounded-md border border-border p-4" data-testid="mobile-pairing">
					{expires > 0 ? <>
						<div className="rounded-sm bg-white p-3"><QRCodeSVG value={pairing.url} size={200} level="M" title="Scan with LearnHarness on your iPhone" /></div>
						<p className="text-center text-xs text-muted-foreground">On your iPhone, open Settings → Connect computer → Scan QR code.</p>
						<p className="text-xs text-muted-foreground">Expires in {Math.floor(expires / 60)}:{String(expires % 60).padStart(2, "0")}</p>
						<button type="button" className={button} data-testid="mobile-copy-link" onClick={() => void run(async () => { await navigator.clipboard.writeText(pairing.url); setCopied(true); })}>{copied ? "Copied" : "Copy pairing link"}</button>
					</> : <p role="status" className="text-xs text-muted-foreground">This code expired. Generate a new QR code to connect.</p>}
				</div>}
			</>}
			{status.devices.length > 0 && <div className="mt-4 border-t border-border pt-4"><h3 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Paired devices</h3>
				{status.devices.map(device => <div key={device.id} className="flex items-center justify-between gap-3 py-2">
					<div className="min-w-0"><p className="truncate font-prose">{device.name}</p><p className="text-xs text-muted-foreground">Paired {new Date(device.pairedAt).toLocaleDateString()}</p></div>
					<button type="button" className={button} disabled={busy} aria-label={`Disconnect ${device.name}`} onClick={() => void run(async () => { setStatus(await bridge.revoke(device.id)); setPairing(null); })}>Disconnect</button>
				</div>)}
			</div>}
		</>}
		{(error || status?.error) && <p role="alert" className="text-xs text-error">{error || status?.error}</p>}
	</SettingsSection>;
}
