/** Frontend entry: one activation for the speech part and the repository part, and one settings page with a section for each. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { activate as activateRepository, mountSettings as mountRepositorySettings } from "./repository/main.ts";
import { activate as activateSpeech, type SharedSound } from "./speech/main.ts";
import { mountSettings as mountSpeechSettings } from "./speech/settings-view.ts";

export async function activate(ctx: PluginFrontendContext): Promise<void> {
  // The speech part hands the repository's word page its player, its one playback slot and its readiness check.
  let sound: SharedSound | undefined;
  ctx.cleanup(activateSpeech(ctx, shared => { sound = shared; }));
  await activateRepository(ctx, sound);
  ctx.cleanup(ctx.registerSettings((container, signal) => {
    const document = container.ownerDocument;
    // Two headed sections, "Text-to-speech" and "Language repository".
    const section = (title: string) => {
      const node = document.createElement("section");
      node.className = "lh-settings-section";
      const heading = document.createElement("h2");
      heading.className = "lh-settings-section__title";
      heading.textContent = title;
      node.append(heading);
      return node;
    };
    const speech = section("Text-to-speech");
    const repository = section("Language repository");
    container.append(speech, repository);
    const disposeSpeech = mountSpeechSettings(speech, signal, ctx);
    mountRepositorySettings(ctx, repository, signal);
    return disposeSpeech;
  }));
}
