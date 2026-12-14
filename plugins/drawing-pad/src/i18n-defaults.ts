// GENERATED FILE - do not hand-edit. Mirrors messages/en.json pluginDrawingPad.*
// byte-for-byte as the local EN fallback (inc-14 Option A). Drift-guard tests pin
// both sides. One shared map covers EVERY key so transitive fallback chains
// (e.g. sheet -> capture -> fonts) can never leak raw keys when a fixture omits ctx.t.
import type { Translate } from "learnharness-plugin-api";

/** Local EN fallback: interpolation semantics mirror src/core/i18n.ts translateIn
 *  exactly (absent values keep the placeholder; no values returns verbatim). */
export const enDefault: Translate = (key, values) => {
  const templates: Record<string, string> = {
    // meta
    "meta.surfaceTitle": "Drawing pad",
    // actions
    "actions.draw": "Draw",
    "actions.drawUnsent": "Draw (unsent)",
    "actions.undoDrawing": "Undo drawing",
    "actions.togglePenEraser": "Toggle pen/eraser",
    "actions.hand": "Hand",
    "actions.pen": "Pen",
    "actions.eraser": "Eraser",
    "actions.zoomOut": "Zoom drawing out",
    "actions.zoomIn": "Zoom drawing in",
    "actions.resetZoom": "Reset drawing zoom",
    // tools
    "tools.pen": "Pen",
    "tools.eraser": "Eraser",
    "tools.hand": "Hand",
    "tools.undo": "Undo",
    "tools.clear": "Clear",
    "tools.zoomOut": "Zoom out",
    "tools.zoomIn": "Zoom in",
    "tools.resetZoom": "Reset zoom to 100%",
    // sheet
    "sheet.sheetAria": "Drawing sheet",
    "sheet.frozenReferenceAlt": "Frozen question reference",
    "sheet.canvasAria": "Draw with a mouse or pen; pan with Hand or a right mouse drag",
    "sheet.preparing": "Preparing drawing sheet…",
    "sheet.preparingQuestion": "Preparing the question…",
    "sheet.toolsAria": "Drawing tools. {tool} selected.",
    "sheet.prepareFailed": "Could not prepare the question. {error} Turn Show question off and on to try again.",
    // reference
    "reference.problem": "Problem",
    "reference.probe": "Probe",
    "reference.recall": "Recall",
    "reference.prediction": "Prediction",
    "reference.check": "Check",
    "reference.explain": "Explain",
    "reference.question": "Question",
    "reference.extraUnknown": "I don't know",
    "reference.extraOther": "Other…",
    "reference.multiSelectSuffix": " · select all that apply",
    // settings
    "settings.darkInkLabel": "Dark mode ink color",
    "settings.lightInkLabel": "Light mode ink color",
    "settings.imageScaleLabel": "Image scale",
    "settings.inkDescription": "Six-digit hex color. Recolors all unsent ink when this app theme mode is active.",
    "settings.imageScaleDescription": "Export percentage (default 50%). Applied before the fixed 2000 × 2000 pixel cap. Does not change the drawing surface.",
    "settings.showQuestionLabel": "Show question",
    "settings.showQuestionDescription": "Show the question on the drawing pad and include it in the image you send. Off by default.",
    // errors
    "errors.percentRange": "Enter a percentage greater than 0 and at most 100.",
    "errors.expectedImageScale": "Expected an imageScale setting.",
    "errors.hexColorHint": "Use a six-digit hex color, for example #facc15.",
    "errors.invalidSettings": "Invalid Drawing Pad settings.",
    "errors.invalidRevision": "Invalid Drawing Pad settings revision.",
    "errors.exactlyOneInk": "Expected exactly one darkInkColor or lightInkColor setting.",
    "errors.validSessionId": "Expected a valid sessionId.",
    "errors.revisionLimit": "Settings revision limit reached.",
    "errors.disabled": "Drawing Pad is disabled.",
    "errors.noViewContext": "This LearnHarness build does not expose the session view context required by Drawing Pad.",
    "errors.sheetReset": "The captured drawing sheet was reset. Review the current input and submit again.",
    "errors.kindChanged": "Drawing session kind changed.",
    "errors.requiresSessionView": "Drawing Pad requires a session view.",
    "errors.expectedShowQuestion": "Expected a showQuestion setting.",
    "errors.invalidQuestionSetting": "Invalid Drawing Pad question setting.",
    // capture
    "capture.readCanvas": "Could not read the drawing canvas.",
    "capture.sheetNotVisible": "The drawing sheet is not visible.",
    "capture.unavailableBrowser": "Drawing is unavailable in this browser.",
    "capture.referenceNotVisible": "The question reference is not visible.",
    "capture.incomplete": "Could not capture the complete question reference.",
    "capture.noInk": "No visible ink could be captured. Your drawing has been kept.",
    "capture.noInkAtResolution": "No visible ink could be captured at the export resolution. Your drawing has been kept.",
    "capture.exportFailed": "Could not export your drawing. Your drawing has been kept.",
    "capture.encodeFailed": "Could not encode your drawing. Your drawing has been kept.",
    "capture.boundsCannotExport": "The drawing bounds cannot be exported. Your drawing has been kept.",
    "capture.poseConfirmFailed": "Could not confirm the current practice problem. Your drawing has been kept.",
    "capture.createCanvas": "Could not create the drawing canvas.",
    // fonts
    "fonts.encode": "Could not encode a reference font.",
    "fonts.read": "Could not read a reference font.",
    "fonts.inspect": "Could not inspect the font stylesheet {href}.",
    "fonts.load": "Could not load a reference font ({status}).",
    "fonts.empty": "A reference font was empty.",
  };
  const tpl = templates[key];
  if (tpl === undefined) return key;
  if (!values) return tpl;
  return tpl.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
};
