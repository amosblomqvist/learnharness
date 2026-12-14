import type { PluginBadgeProps, PluginFrontendContext } from "learnharness-plugin-api";
import type { Translate } from "learnharness-plugin-api";
import { mountDisclosure } from "./disclosure.ts";
import type { CodingTestResult } from "./test-result.ts";
import { enDefault } from "./i18n-defaults.ts";

export function testResultBadge({ status }: CodingTestResult, t: Translate = enDefault): PluginBadgeProps {
  if (status === "passed") return { text: t("badges.testsPassed"), color: "var(--lh-success)" };
  if (status === "failed") return { text: t("badges.testsFailed"), color: "var(--lh-error)" };
  return { text: t("badges.couldNotRunTests") };
}

/** Output stays in the provided footer/body. Only legacy hosts need us to mount the badge. */
export function mountTestResult(container: HTMLElement, ui: Pick<PluginFrontendContext["ui"], "mountBadge">, result: CodingTestResult, signal: AbortSignal, legacyBadge?: { headerContainer?: HTMLElement }, t: Translate = enDefault): () => void {
  if (signal.aborted) return () => {};
  const document = container.ownerDocument;
  const root = document.createElement("div");
  root.className = "lh-coding-test-result";
  root.dataset.testStatus = result.status;
  const badgeRoot = legacyBadge ? document.createElement("span") : undefined;
  if (badgeRoot) {
    badgeRoot.className = "lh-coding-test-result__badge";
    badgeRoot.dataset.testStatus = result.status;
    (legacyBadge?.headerContainer ?? root).append(badgeRoot);
  }
  container.append(root);
  let badge: ReturnType<PluginFrontendContext["ui"]["mountBadge"]> | undefined;
  let outputCleanup: (() => void) | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    try { outputCleanup?.(); }
    finally {
      try { badge?.dispose(); }
      finally { badgeRoot?.remove(); root.remove(); }
    }
  };
  signal.addEventListener("abort", dispose, { once: true });
  try {
    if (badgeRoot) {
      badge = ui.mountBadge(badgeRoot, testResultBadge(result, t), { signal });
      if (disposed) { badge.dispose(); return dispose; }
    }
    if (result.stdout !== "" || result.stderr !== "" || result.message || result.stdoutTruncated || result.stderrTruncated) {
      outputCleanup = mountDisclosure(root, "test-output", t("disclosures.testOutput"), signal, body => {
        if (result.message) {
          const message = document.createElement("p");
          message.textContent = result.message;
          body.append(message);
        }
        for (const [label, text, truncated] of [["Stdout", result.stdout, result.stdoutTruncated], ["Stderr", result.stderr, result.stderrTruncated]] as const) {
          if (text !== "") {
            const block = document.createElement("div");
            block.className = "lh-coding-question";
            const heading = document.createElement("div");
            heading.className = "lh-coding-question__header";
            heading.textContent = label;
            const output = document.createElement("pre");
            output.textContent = text;
            block.append(heading, output);
            body.append(block);
          }
          if (truncated) {
            const notice = document.createElement("p");
            notice.textContent = t("results.truncatedAtLimit", { label });
            body.append(notice);
          }
        }
      }, t("disclosures.hideTestOutput"));
      if (disposed) outputCleanup();
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}
