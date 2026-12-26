"use client";
import { useEffect, useRef, useState } from "react";
import { isLessonSize, type ChatSettings } from "@/src/core";
import { ModelPickerPill } from "./model-picker-pill";
import { MenuShell } from "./menu-shell";
import { useInteractionLayers } from "./interaction-layers";
import { notifySettingsSaved, useSettingsSaved } from "./settings-signal";

export function LessonSizeControl({ chatId, sessionSettings, sessionReady }: { chatId?: string; sessionSettings?: ChatSettings; sessionReady?: boolean }) {
 const anchor = useRef<HTMLDivElement>(null);
 const interactions = useInteractionLayers();
 const [open, setOpen] = useState(false);
 const [level, setLevel] = useState(1);
 const [complexity, setComplexity] = useState(1);
 const [openEnded, setOpenEnded] = useState(false);
 const [ready, setReady] = useState(false);
 const [saving, setSaving] = useState(false);
 const [error, setError] = useState("");
 const [signal, setSignal] = useState(0);
 useSettingsSaved(() => setSignal(value => value + 1));
 useEffect(() => {
  if (!open) return;
  const onPointerDown = (event: PointerEvent) => {
   const popup = interactions.getTopLayer();
   if (popup?.kind !== "popup" || popup.anchorRef?.current !== anchor.current || !interactions.isElementEligible(popup.rootRef.current)) return;
   const target = event.target;
   if (!(target instanceof Node)) return;
   if (anchor.current?.contains(target) || popup.rootRef.current?.contains(target)) return;
   setOpen(false);
  };
  document.addEventListener("pointerdown", onPointerDown);
  return () => document.removeEventListener("pointerdown", onPointerDown);
 }, [open, interactions]);
 const url = chatId ? `/api/chats/${chatId}` : "/api/settings";
 useEffect(() => {
  let active = true;
  setReady(false);
  if (chatId && !sessionReady) return;
  const read = chatId ? Promise.resolve({ settings: sessionSettings }) : fetch(url).then(async r => { if (!r.ok) throw Error("Cannot load lesson size"); return r.json(); });
  read.then(body => { if (active) { const value = chatId ? body.settings?.lessonSize : body.settings?.general?.lessonSize; setLevel(isLessonSize(value) ? value : 1); setComplexity(isLessonSize((chatId ? body.settings : body.settings?.general)?.problemComplexity) ? (chatId ? body.settings : body.settings?.general).problemComplexity : 1);
 const prefs = chatId ? body.settings : body.settings?.general;
 if (prefs?.openEndedAnswers !== undefined) setOpenEnded(prefs.openEndedAnswers);
 else fetch("/api/settings").then(r => { if (!r.ok) throw Error("Cannot load answer mode"); return r.json(); }).then(data => { if (active) setOpenEnded(data.settings?.agent?.tools?.explain === true); }).catch(e => { if (active) setError(e.message); });
 setReady(true); setError(""); } })
   .catch(e => { if (active) setError(e.message); });
  return () => { active = false; };
 }, [url, chatId, signal, sessionSettings, sessionReady]);
 async function save(patch: { lessonSize?: number; problemComplexity?: number; openEndedAnswers?: boolean }) {
  setSaving(true); setError("");
  try {
   const current = await fetch(url);
   if (!current.ok) throw Error("Cannot load current settings");
   const body = await current.json();
   const settings = chatId ? body.settings : body.settings?.general;
   const response = await fetch(chatId ? `${url}/settings` : "/api/settings/general", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...settings, ...patch }),
   });
   if (!response.ok) throw Error("Could not save lesson size");
   if (patch.lessonSize !== undefined) setLevel(patch.lessonSize);
   if (patch.problemComplexity !== undefined) setComplexity(patch.problemComplexity);
   if (patch.openEndedAnswers !== undefined) setOpenEnded(patch.openEndedAnswers); notifySettingsSaved(chatId ? "models" : "general");
  } catch (e) { setError(e instanceof Error ? e.message : "Could not save lesson size"); }
  finally { setSaving(false); }
 }
 return <div ref={anchor} className="relative">
  <ModelPickerPill aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={`Lesson turn size ${level}, problem complexity ${complexity}${openEnded ? ", free response questions enabled" : ""}`}>{level} | {complexity}{openEnded ? " FRQ" : ""}</ModelPickerPill>
  {open && <MenuShell anchorRef={anchor} testid="lesson-size-dialog" preferredSide="up" fitViewport highlightOptions={false} onClose={() => { setOpen(false); return "closed"; }} menuClass="w-72 rounded-xl border bg-card p-4 shadow-xl">
   <div role="dialog" aria-label="Lesson settings" className="space-y-4 text-sm font-normal">
    <div>
     <label htmlFor="lesson-step-size">Lesson turn size</label>
     <input id="lesson-step-size" className="lesson-settings-slider" type="range" min={1} max={5} step={1} value={level} disabled={!ready || saving}
      onChange={e => setLevel(Number(e.target.value))}
      onPointerUp={e => void save({ lessonSize: Number(e.currentTarget.value) })}
      onKeyUp={e => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) void save({ lessonSize: Number(e.currentTarget.value) }); }} />
     <SliderTicks />
    </div>
    <div>
     <label htmlFor="problem-complexity">Problem complexity</label>
     <input id="problem-complexity" className="lesson-settings-slider" type="range" min={1} max={5} step={1} value={complexity} disabled={!ready || saving}
      onChange={e => setComplexity(Number(e.target.value))}
      onPointerUp={e => void save({ problemComplexity: Number(e.currentTarget.value) })}
      onKeyUp={e => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) void save({ problemComplexity: Number(e.currentTarget.value) }); }} />
     <SliderTicks />
    </div>
    <div className="flex items-center justify-between gap-3">
     <span id="free-response-label">Free Response Questions</span>
     <button type="button" role="switch" aria-checked={openEnded} aria-labelledby="free-response-label" disabled={!ready || saving}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${openEnded ? "bg-primary" : "bg-muted-foreground/40"}`}
      onClick={() => void save({ openEndedAnswers: !openEnded })}>
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-background shadow transition-transform ${openEnded ? "left-0.5 translate-x-4" : "left-0.5"}`} />
     </button>
    </div>
    {error && <p role="alert">{error}</p>}
   </div>
  </MenuShell>}
 </div>;
}

function SliderTicks() {
 return <div aria-hidden="true" className="mx-[7px] flex justify-between text-xs text-muted-foreground">
  {[1, 2, 3, 4, 5].map(value => <span key={value} className="flex w-0 flex-col items-center gap-1"><span className="h-1 w-px bg-current" />{value}</span>)}
 </div>;
}
