import type { AssistantMessage, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

export function savedWorkAvailable(assertCurrent?: () => void): boolean {
	try { assertCurrent?.(); return true; }
	catch { return false; }
}

export function savedWorkRevoked(): DOMException {
	return new DOMException("The saved session no longer authorizes this work.", "AbortError");
}

/** Guard the host's read of an admitted request, not the SDK's accounting.
 * Pi reads result() separately from the terminal event (and also uses it for
 * result-only streams). Raw diagnostics run upstream of BOTH boundaries. */
export function guardSavedWorkStream(stream: StreamFunction, assertCurrent?: () => void): StreamFunction {
	if (!assertCurrent) return stream;
	return (model, context, options?: SimpleStreamOptions) => {
		assertCurrent();
		const raw = options?.onProviderStreamEvent;
		const source = stream(model, context, raw ? {
			...options,
			onProviderStreamEvent: (event, nativeModel) => {
				if (savedWorkAvailable(assertCurrent)) return raw(event, nativeModel);
			},
		} : options);
		return new class extends AssistantMessageEventStream {
			override async *[Symbol.asyncIterator]() {
				try {
					assertCurrent();
					for await (const event of source) {
						assertCurrent();
						yield event;
						assertCurrent();
					}
					assertCurrent();
				} catch (error) {
					assertCurrent(); // never surface a late provider error containing content
					throw error;
				} finally {
					if (!savedWorkAvailable(assertCurrent)) source.end();
				}
			}
			override async result(): Promise<AssistantMessage> {
				assertCurrent();
				try {
					const result = await source.result();
					assertCurrent();
					return result;
				} catch (error) {
					assertCurrent();
					throw error;
				}
			}
			override end(result?: AssistantMessage): void { source.end(result); }
		}();
	};
}
