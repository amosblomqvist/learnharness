import type { PluginBadgeProps, PluginFrontendContext, PluginI18n } from "learnharness-plugin-api";
import { mountDisclosure } from "./disclosure.ts";
import { createTranslator } from "./i18n.ts";
import type { CodingTestResult } from "./test-result.ts";

export function testResultBadge({ status }: CodingTestResult, i18n?: Partial<PluginI18n> | null): PluginBadgeProps {
  const tr = createTranslator(i18n);
  if (status === "passed") return { text: tr.t("tests.passed"), color: "var(--lh-success)" };
  if (status === "failed") return { text: tr.t("tests.failed"), color: "var(--lh-error)" };
  return { text: tr.t("tests.error") };
}

/** Output stays in the provided footer/body. Only legacy hosts need us to mount the badge. */
export function mountTestResult(
  container: HTMLElement,
  ui: Pick<PluginFrontendContext["ui"], "mountBadge">,
  result: CodingTestResult,
  signal: AbortSignal,
  legacyBadge?: { headerContainer?: HTMLElement },
  i18n?: Partial<PluginI18n> | null,
): () => void {
  if (signal.aborted) return () => {};
  const tr = createTranslator(i18n);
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
  const streamNodes: Array<{ key: "tests.stdout" | "tests.stderr"; heading?: HTMLElement; notice?: HTMLElement }> = [];
  const unsubscribeLocale = tr.onChange(() => {
    if (disposed || signal.aborted) return;
    badge?.update(testResultBadge(result, i18n));
    for (const node of streamNodes) {
      const label = tr.t(node.key);
      if (node.heading) node.heading.textContent = label;
      if (node.notice) node.notice.textContent = tr.t("tests.truncated", { label });
    }
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unsubscribeLocale();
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
      badge = ui.mountBadge(badgeRoot, testResultBadge(result, i18n), { signal });
      if (disposed) { badge.dispose(); return dispose; }
    }
    if (result.stdout !== "" || result.stderr !== "" || result.message || result.stdoutTruncated || result.stderrTruncated) {
      outputCleanup = mountDisclosure(
        root,
        "test-output",
        tr.t("tests.output"),
        signal,
        body => {
          streamNodes.length = 0;
          if (result.message) {
            const message = document.createElement("p");
            message.textContent = result.message;
            body.append(message);
          }
          for (const [key, text, truncated] of [["tests.stdout", result.stdout, result.stdoutTruncated], ["tests.stderr", result.stderr, result.stderrTruncated]] as const) {
            const entry: { key: "tests.stdout" | "tests.stderr"; heading?: HTMLElement; notice?: HTMLElement } = { key };
            const label = tr.t(key);
            if (text !== "") {
              const block = document.createElement("div");
              block.className = "lh-coding-question";
              const heading = document.createElement("div");
              heading.className = "lh-coding-question__header";
              heading.textContent = label;
              entry.heading = heading;
              const output = document.createElement("pre");
              output.textContent = text;
              block.append(heading, output);
              body.append(block);
            }
            if (truncated) {
              const notice = document.createElement("p");
              notice.textContent = tr.t("tests.truncated", { label });
              entry.notice = notice;
              body.append(notice);
            }
            streamNodes.push(entry);
          }
          return () => { streamNodes.length = 0; };
        },
        {
          getLabels: () => ({ show: tr.t("tests.output"), hide: tr.t("tests.hideOutput") }),
          subscribeLocale: listener => tr.onChange(() => listener()),
        },
      );
      if (disposed) outputCleanup();
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}
