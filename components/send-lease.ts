/**
 * ONE SEND AT A TIME (the chat composer, question dock and practice dock).
 * The lease is taken at the press — before the dictation finish — and
 * released when the POST is acknowledged or refused (the session send's
 * delivery-settled callback), never at stream completion. A press while the
 * lease is held is ignored; once acknowledged, Enter during the turn steers.
 */
export class SendLease {
	private holder: object | null = null;

	constructor(private readonly changed: (held: boolean) => void = () => {}) {}

	get held(): boolean {
		return this.holder !== null;
	}

	/** `current` is checked before and after `prepare`; `deliver` gets the
	 * release to hand to the session's delivery-settled callback. Every other
	 * exit releases too. A thrown error is reported and the send is refused. */
	async run(
		current: () => boolean,
		prepare: () => Promise<void>,
		deliver: (release: () => void) => boolean | Promise<boolean>,
		onError: (error: unknown) => void,
	): Promise<boolean> {
		if (this.holder || !current()) return false;
		const token = {};
		this.holder = token;
		this.changed(true);
		const release = () => {
			if (this.holder !== token) return;
			this.holder = null;
			this.changed(false);
		};
		try {
			await prepare();
			if (!current()) return false;
			return await deliver(release);
		} catch (error) {
			onError(error);
			return false;
		} finally {
			release();
		}
	}
}
