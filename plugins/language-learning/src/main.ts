/** Frontend entry: one activation for the speech part and the repository part, the first-time setup, and one settings
 * page: the languages, then speech, then the review share and the reset button. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { activate as activateRepository, mountReviewSetting, mountSettings as mountRepositorySettings } from "./repository/main.ts";
import { activate as activateSpeech, type SharedSound } from "./speech/main.ts";
import { mountSettings as mountSpeechSettings } from "./speech/settings-view.ts";
import { activateSetup } from "./setup.ts";

export async function activate(ctx: PluginFrontendContext): Promise<void> {
  // The speech part hands the repository's word page its player, its one playback slot and its readiness check.
  let sound: SharedSound | undefined;
  ctx.cleanup(activateSpeech(ctx, shared => { sound = shared; }));
  await activateRepository(ctx, sound);
  ctx.cleanup(activateSetup(ctx));
  ctx.cleanup(ctx.registerSettings((container, signal) => {
    const document = container.ownerDocument;
    const part = (className: string) => {
      const node = document.createElement("div");
      node.className = className;
      return node;
    };
    const page = part("lh-settings"), languages = part(""), speech = part(""), review = part(""), end = part("lh-settings__end");
    page.append(languages, speech, review, end);
    container.append(page);
    mountRepositorySettings(ctx, languages, signal);
    const disposeSpeech = mountSpeechSettings(speech, signal, ctx);
    mountReviewSetting(ctx, review, signal);
    mountReset(ctx, end, signal);
    return () => { disposeSpeech(); page.remove(); };
  }));
}

/** "Reset to defaults": the speech choices, and the weights and limits kept in settings.json. The languages, their
 * regions and the API key stay. */
function mountReset(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): void {
  const document = container.ownerDocument;
  const button = document.createElement("div");
  const error = document.createElement("p");
  error.className = "lr-error";
  error.setAttribute("role", "alert");
  container.append(button, error);
  ctx.ui.mountButton(button, { label: "Reset to defaults", variant: "destructive", onClick: async () => {
    error.textContent = "";
    try {
      await ctx.call("reset-speech-settings");
      await ctx.call("reset-settings");
    } catch (cause) { error.textContent = cause instanceof Error && cause.message ? cause.message : "Couldn't reset. Try again."; }
  } }, { signal });
}
