// GENERATED FILE - do not hand-edit. Mirrors messages/en.json pluginRichCodeBlocks.*
// byte-for-byte as the local EN fallback (inc-14 Option A). Drift-guard tests pin
// both sides. One shared map covers EVERY key so transitive fallback chains
// (e.g. render -> contract -> tex-runner) can never leak raw keys when a fixture omits ctx.t.
import type { Translate } from "learnharness-plugin-api";

/** Local EN fallback: interpolation semantics mirror src/core/i18n.ts translateIn
 *  exactly (absent values keep the placeholder; no values returns verbatim). */
export const enDefault: Translate = (key, values) => {
  const templates: Record<string, string> = {
    // labels
    "labels.chemicalStructures": "Chemical structures",
    "labels.musicalNotation": "Musical notation",
    "labels.technicalDiagrams": "Technical diagrams",
    // settings
    "settings.invalidSettings": "Invalid Rich code blocks settings.",
    "settings.unsupportedVersion": "Unsupported Rich code blocks settings version; the saved file has not been changed.",
    "settings.unknownFields": "Unknown Rich code blocks settings fields.",
    "settings.changeMissingBoth": "A family and boolean enabled value are required.",
    "settings.changeUnknownFamily": "A known family and boolean enabled value are required.",
    // limits
    "limits.svgTooLarge": "Rendered SVG exceeds the 2 MiB limit.",
    "limits.sourceExceedsKiB": "{language} source exceeds the {limit} KiB limit.",
    "limits.emptySource": "Empty {language} source.",
    // render
    "render.smilesSingleMolecule": "Use one SMILES molecule per block, without prose or reaction notation.",
    "render.abcHeaders": "ABC requires X:, M:, L: and K: headers.",
    "render.abcSingleTune": "Use one ABC tune per block.",
    "render.abcNoScore": "ABC did not produce a score.",
    "render.unsupportedLanguage": "Unsupported code-block language.",
    // svg
    "svg.doctypeDeclarations": "SVG document declarations are not supported.",
    "svg.invalidSvg": "The renderer did not produce a valid SVG.",
    "svg.badDimensions": "SVG dimensions are missing or invalid.",
    "svg.cyclicReferences": "Cyclic SVG references are not supported.",
    "svg.expandedLimit": "SVG references exceed the 2 MiB expanded output limit.",
    // tex
    "tex.queueFull": "The TeX render queue is full (16 waiting jobs).",
    "tex.invalidWorkerResult": "Invalid TeX worker result.",
    "tex.workerFailed": "The TeX worker failed.",
    "tex.workerUnreadable": "The TeX worker returned an unreadable result.",
    "tex.cannotStart": "Could not start TeX rendering.",
    "tex.resourcesLocal": "TeX resources must be local plugin assets.",
    "tex.renderingCancelled": "Rendering cancelled.",
    "tex.timeoutExceeded.one": "TeX rendering exceeded {seconds} seconds.",
    "tex.timeoutExceeded.few": "TeX rendering exceeded {seconds} seconds.",
    "tex.timeoutExceeded.many": "TeX rendering exceeded {seconds} seconds.",
    "tex.timeoutExceeded.other": "TeX rendering exceeded {seconds} seconds.",
    // diagnostics
    "diagnostics.renderingFailed": "TeX rendering failed.",
    "diagnostics.lineContext": " Line {line}: {source}",
    "diagnostics.compilationFailed": "TeX compilation failed: {details}",
    // backend
    "backend.disabled": "Rich code blocks is disabled.",
    "backend.revisionLimit": "Settings revision limit reached.",
  };
  const tpl = templates[key];
  if (tpl === undefined) return key;
  if (!values) return tpl;
  return tpl.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
};
