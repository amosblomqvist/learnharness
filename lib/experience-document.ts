// The same opaque-origin document runs in the tutor preview and the learner panel.
// Insert state only as a quoted JSON string, never as executable markup.
export function experienceDocument(
	html: string,
	state: string,
	mode: string,
	theme: Record<string, string>,
	instance: string,
) {
	const seed = JSON.stringify({ state, mode, theme, instance }).replaceAll("<", "\\u003c");
	return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <style>
 :root{--background:#fff;--foreground:#202020;--card:#f6f6f6;--border:#ddd;--muted-foreground:#666;--primary:#252525;--primary-foreground:white;--accent:#ececec;--info:#367cc9;font:14px/1.5 system-ui;color:var(--foreground);background:var(--background)}
 *{box-sizing:border-box}body{margin:0;padding:16px}button,input,select,textarea{font:inherit;color:inherit;accent-color:var(--info)}button,select,input:not([type=range]),textarea{background:var(--card);border:1px solid var(--border);padding:6px 10px;border-radius:8px}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}button:enabled:hover{background:var(--accent)}button.primary{color:var(--primary-foreground);background:var(--primary)}button:enabled:active{transform:scale(.97)}
 .panel{border:1px solid var(--border);border-radius:14px;padding:14px;background:var(--card)}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}td,th{text-align:left;padding:6px;border-bottom:1px solid var(--border)}svg,canvas,img{max-width:100%}
 @media(prefers-reduced-motion:reduce){button:enabled:active{transform:none}}
 </style><script>(()=>{
 const {state,mode,theme,instance}=${seed};
 const apply=vars=>{for(const [k,v] of Object.entries(vars))document.documentElement.style.setProperty(k,v)};
 apply(theme);addEventListener("message",e=>{if(e.source===parent&&e.data?.instance===instance&&e.data.theme)apply(e.data.theme)});
 const send=(type,value)=>parent.postMessage({instance,type,value},"*");
 const fail=error=>send("experience-error",String(error).slice(0,300));
 addEventListener("error",e=>fail(e.message||"Resource failed"));
 addEventListener("unhandledrejection",e=>fail(e.reason));
 const el=(name,text)=>{const n=document.createElement(name);if(text!=null)n.textContent=text;return n};
 window.lesson={state:JSON.parse(state),mode,save(next){
 const raw=JSON.stringify(next);
 if(!raw||raw.length>24000||raw[0]!=="{")throw Error("Save a JSON object under 24000 characters");
 this.state=JSON.parse(raw);send("experience-save",raw);
 },slider(label,min,max,step,value,change){
 const row=el("label",label+" "),out=el("output",value),input=el("input");
 Object.assign(input,{type:"range",min,max,step,value});input.style.width="100%";input.oninput=()=>{out.value=input.value;change(+input.value)};row.append(out,input);return row;
 },table(headers,rows){
 const table=el("table");for(const [i,row] of [headers,...rows].entries()){const tr=el("tr");for(const v of row)tr.append(el(i?"td":"th",v));table.append(tr)}return table;
 },line(values){
 const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg"),line=document.createElementNS(ns,"polyline"),lo=Math.min(...values),hi=Math.max(...values);
 svg.setAttribute("viewBox","0 0 400 120");line.setAttribute("points",values.map((v,i)=>[4+392*i/Math.max(1,values.length-1),hi===lo?60:114-108*(v-lo)/(hi-lo)].join(",")).join(" "));line.setAttribute("stroke","var(--info)");line.setAttribute("stroke-width","2");line.setAttribute("fill","none");svg.append(line);return svg;
 }};
 })()</script>${html}`;
}
