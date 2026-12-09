export interface MobileAccessStatus {
	available: boolean;
	enabled: boolean;
	remote: boolean;
	/** The only phone link: http://<tailnet IPv4>:<port>, when configured. */
	directUrl?: string | null;
	message: string;
	directSetupCommand?: string;
	transport?: "desktop" | "web";
}
export interface MobileAccessBridge {
	status(): Promise<MobileAccessStatus>;
	refresh(): Promise<MobileAccessStatus>;
	enable(enabled: boolean): Promise<MobileAccessStatus>;
	preview(size: string): Promise<MobileAccessStatus>;
}
