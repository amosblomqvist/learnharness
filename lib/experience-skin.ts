// The first important cascade layer owns the UI, including in saved documents
// with their own stylesheets. Leave scene geometry and illustration inks alone.
export const experienceSkin = `
:root {
 --background:#fff;--foreground:#202020;--card:#f6f6f6;--border:#ddd;
 --muted-foreground:#666;--primary:#252525;--primary-foreground:white;
 --accent:#ececec;--info:#367cc9;--lh-success:#16803c;--lh-error:#c93232;--lh-warning:#975700;
 --radius:8px;--font-ui:system-ui,sans-serif;--font-mono:ui-monospace,monospace;
 --space:4px;--scheme:light;
}
*{box-sizing:border-box}
body{margin:0;padding:16px}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.stack{display:grid;gap:12px}
.panel{padding:12px}
.muted,small{color:var(--muted-foreground)}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
td,th{text-align:left;padding:8px;border-bottom:1px solid var(--border)}
th{font-weight:500;color:var(--muted-foreground)}
@layer harness {
 html,body{
  font:14px/1.5 var(--font-ui)!important;color:var(--foreground)!important;
  background:var(--background)!important;color-scheme:var(--scheme)!important;
 }
 .panel,.box,.stat,fieldset{
  background-color:var(--card)!important;color:var(--foreground)!important;
  border:1px solid var(--border)!important;border-radius:calc(var(--radius) + 4px)!important;
  box-shadow:none!important;
 }
 /* Rectangular diagram nodes with arrow markers. Keep data series, selection
    outlines, illustrations and progress bars in the author's own colors. */
 svg:has(marker):has(g > rect + text) g > rect:first-child:has(+ text){fill:var(--card)}
 svg:has(marker):has(g > rect + text) text[fill]{fill:var(--foreground)}
 svg:has(marker):has(g > rect + text) text[paint-order=stroke]{stroke:var(--background)}
 code,pre,kbd,.mono,output{font-family:var(--font-mono)!important}
 button,input,select,textarea{
  font:500 13px/1.4 var(--font-ui)!important;accent-color:var(--primary)!important;
  color:var(--foreground)!important;
 }
 button,select,textarea,input:not([type=range],[type=checkbox],[type=radio],[type=color],[type=file],[type=image]){
  background:var(--background)!important;border:1px solid var(--border)!important;
  border-radius:var(--radius)!important;padding:6px 10px;box-shadow:none!important;
 }
 button,select{cursor:pointer}
 button:enabled:hover,select:enabled:hover{background:var(--accent)!important}
 button:is(.primary,.go,[aria-pressed=true],[aria-selected=true],.on){
  background:var(--primary)!important;color:var(--primary-foreground)!important;border-color:transparent!important;
 }
 button:is(.primary,.go):enabled:hover{background:color-mix(in srgb,var(--primary) 88%,var(--background))!important}
 :focus-visible{outline:2px solid var(--lh-accent,var(--foreground))!important;outline-offset:2px!important}
 :disabled{opacity:.5!important;cursor:default!important}
 @media(prefers-reduced-motion:no-preference){
  button{transition:background-color 120ms,scale 100ms}
  button:enabled:active{scale:.97}
 }
}
`;

// Migrate literal UI colors in older generated stylesheets at render time.
// CSSOM splits shorthands and keeps layout, selectors and media queries intact.
// Token references and multi-colour graphics stay live across theme changes.
export const adaptExperienceStyles = `
addEventListener("DOMContentLoaded",()=>{
 const adapt=style=>{
  for(const key of Array.from(style)){
   const value=style.getPropertyValue(key);
   let token;
   if(key==="font-family"&&!value.includes("var(")) token=/mono/i.test(value)?"font-mono":"font-ui";
   else if(/^(color|background-color|border-.*-color)$/.test(key)){
    const match=value.match(/^rgb\\((\\d+), (\\d+), (\\d+)\\)$/);
    if(!match) continue;
    const [r,g,b]=match.slice(1).map(Number);
    const light=(r*3+g*6+b)/10;
    if(key==="color"){
     if(r>g+55&&r>b+55) token=g>b+45?"lh-warning":"lh-error";
     else if(g>r+70&&g>b+15) token="lh-success";
     else token=light>95&&light<195?"muted-foreground":"foreground";
    }else if(key==="background-color"){
     if(Math.max(r,g,b)-Math.min(r,g,b)>75) continue;
     token=light<30||light>248?"background":"card";
    }else token="border";
   }
   if(key==="background-image" && /^radial-gradient\\(rgb\\(.*?\\) 1px, (?:transparent|rgba\\(0, 0, 0, 0\\)) 1px\\)$/.test(value))
    style.setProperty(key,"radial-gradient(var(--border) 1px, transparent 1px)");
   if(token) style.setProperty(key,"var(--"+token+")",style.getPropertyPriority(key));
  }
 };
 const walk=rules=>{for(const rule of rules){
  if(rule instanceof CSSStyleRule) adapt(rule.style);
  if(rule.cssRules) walk(rule.cssRules);
 }};
 for(const sheet of Array.from(document.styleSheets).slice(1)) walk(sheet.cssRules);
 for(const node of document.querySelectorAll("[style]")) if(node instanceof HTMLElement) adapt(node.style);
});
`;
