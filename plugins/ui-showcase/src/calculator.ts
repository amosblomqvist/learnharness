import type { PluginFrontendContext } from "learnharness-plugin-api";
import { element } from "./dom.ts";

function calculate(text: string): string {
  const match = /^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*([+\-*/])\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*$/.exec(text);
  if (!match) return "Enter two numbers and +, −, * or /.";
  const a = Number(match[1]), b = Number(match[3]);
  if (match[2] === "/" && b === 0) return "Cannot divide by zero.";
  const result = match[2] === "+" ? a + b : match[2] === "-" ? a - b : match[2] === "*" ? a * b : a / b;
  return Number.isFinite(result) ? String(Number(result.toPrecision(12))) : "Result is out of range.";
}

/** A bounded native-button trigger and an arbitrary-content transient tool. */
export function registerCalculator(ctx: PluginFrontendContext): () => void {
  return ctx.registerTopBarItem({
    id: "calculator", label: "Calculator", width: 96, sessions: ["teaching", "practice"], views: ["gallery"],
    mount(slot, { signal }) {
      const trigger = element("button", "Calculator", "h-9 w-full rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground");
      trigger.type = "button";
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-expanded", "false");
      slot.append(trigger);
      trigger.onclick = () => {
        ctx.ui.openPopover(trigger, {
          title: "Showcase calculator",
          content(container, popupSignal) {
            trigger.setAttribute("aria-expanded", "true");
            const label = element("label", "Expression", "grid w-56 max-w-full gap-2 text-xs");
            const input = element("input", undefined, "w-full rounded-md border bg-background px-2 py-1 text-sm");
            input.placeholder = "e.g. 12 * 8";
            const result = element("output", calculate(""), "block pt-2 tabular-nums");
            result.setAttribute("aria-live", "polite");
            input.oninput = () => { if (!popupSignal.aborted) result.value = calculate(input.value.replaceAll("−", "-")); };
            label.append(input);
            container.append(label, result);
            return () => { trigger.setAttribute("aria-expanded", "false"); };
          },
        }, { signal });
      };
      return () => { trigger.onclick = null; };
    },
  });
}
