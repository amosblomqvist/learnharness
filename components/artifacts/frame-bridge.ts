/**
 * The sandboxed-iframe bridge shared by demo cards and inline widgets
 * (contracts.ts "Demo iframe bridge"). The host injects it into every
 * document — never the model's job: ResizeObserver → postMessage
 * {type:"demo-resize",height} (the parent sizes the iframe) and
 * window.onerror → {type:"demo-error",message}. Pure, so tests cover it
 * without a DOM.
 */

export const FRAME_BRIDGE_SCRIPT = `<script>(function(){
var send=function(m){try{parent.postMessage(m,"*")}catch(e){}};
var post=function(){
var b=document.body;
if(!b){send({type:"demo-resize",height:document.documentElement.scrollHeight});return}
var h=Math.max(b.scrollHeight,b.getBoundingClientRect().height);
var cs=getComputedStyle(b);
h+=(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
send({type:"demo-resize",height:Math.ceil(h)})
};
if(typeof ResizeObserver!=="undefined"){new ResizeObserver(post).observe(document.documentElement)}
window.addEventListener("resize",post);
window.addEventListener("load",post);
window.addEventListener("error",function(e){send({type:"demo-error",message:e.message||String(e)})});
setTimeout(post,50);
setTimeout(post,400);
})();</script>`;

/** The iframe document: `headStyle` (CSS) right after `<head>` (prepended
 * when there is no head) and the bridge before `</body>` (appended when
 * there is no body close). */
export function buildFrameSrcDoc(html: string, headStyle?: string): string {
	let doc = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => `${FRAME_BRIDGE_SCRIPT}</body>`) : `${html}${FRAME_BRIDGE_SCRIPT}`;
	if (headStyle !== undefined) {
		const style = `<style>${headStyle}</style>`;
		doc = /<head(\s[^>]*)?>/i.test(doc) ? doc.replace(/<head(\s[^>]*)?>/i, (open) => `${open}${style}`) : `${style}${doc}`;
	}
	return doc;
}

export interface FrameBridgeState {
	height: number | null;
	error: string | null;
}

export const INITIAL_FRAME_BRIDGE_STATE: FrameBridgeState = { height: null, error: null };

export interface HeightBounds {
	min: number;
	max: number;
}

export function clampHeight(height: number, { min, max }: HeightBounds): number {
	return Math.min(Math.max(Math.round(height), min), max);
}

/** Pure reducer over incoming postMessage data (contracts.ts DemoBridgeMessage). */
export function reduceFrameBridgeState(state: FrameBridgeState, data: unknown, bounds: HeightBounds): FrameBridgeState {
	if (typeof data !== "object" || data === null) return state;
	const message = data as { type?: unknown; height?: unknown; message?: unknown };
	if (message.type === "demo-resize") {
		if (typeof message.height !== "number" || !Number.isFinite(message.height) || message.height <= 0) return state;
		const height = clampHeight(message.height, bounds);
		return height === state.height ? state : { ...state, height };
	}
	if (message.type === "demo-error") {
		const text = typeof message.message === "string" && message.message.trim() ? message.message : "unknown error";
		return text === state.error ? state : { ...state, error: text };
	}
	return state;
}
