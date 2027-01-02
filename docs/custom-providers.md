# Custom and local models

LearnHarness supports **several custom OpenAI-compatible endpoints, each with its own name, URL, credentials, and models** — including a local model server. The setup/UI builds on PR #62 by Daniel Buckner and Abhishek Thakur. Pi handles inference, message conversion, tools, streaming, and reasoning effort. [Claude Code](claude-code.md) is a separate provider.

## Connect

1. Open **Settings → Providers → + Add a provider → Custom endpoint**, or choose **+ Add a provider → Custom endpoint** in **Set up your providers**. Choose it again for each further endpoint; a record holds up to 20.
2. Name it. The name is what the providers list and the model picker show, so name two endpoints that share a host differently.
3. Enter the complete API base URL, such as `http://localhost:11434/v1`. LearnHarness **does not append `/v1`**. HTTP/HTTPS and private-network addresses are supported; embedded credentials, query strings, fragments, and discovery redirects are rejected.
4. Choose **Keyless** or **API key**. Keyless ignores saved/environment custom keys. Each endpoint keeps its own key; the one migrated from the single-endpoint era also honors `CUSTOM_OPENAI_API_KEY`, where a real environment value overrides a saved one.
5. Optionally enter model IDs, separated by commas or whitespace, for servers without working model discovery.
6. Click **Connect**, then select Strong, Cheap, and Vision models. Models carry their endpoint's id, so two endpoints may offer a model with the same name.

A key is bound to one endpoint's canonical URL and authentication mode. Changing that URL requires a new effective key or explicit consent to reuse it; it is never silently forwarded, and it never authorizes another endpoint. Clearing the API key input keeps API key mode selected: leave it blank to keep the authorized effective key, or explicitly select Keyless to connect without a key. Use this editor—not generic key management—to change custom credentials.

Connect requests `GET <base>/models`; reported metadata wins over duplicate entered IDs. A nonfatal discovery failure can fall back to entered IDs. At the same URL, fallback preserves the previous model snapshot/pins; a different URL starts its own snapshot. **401/403, redirects, response-size, and model-count violations fail even with entered IDs.** A failed connect without fallback leaves configuration unchanged.

Discovery is not a continuous health or capability check. LearnHarness does not install a backend, download models, or perform custom-endpoint OAuth.

## Budgets and reasoning

Edit each model's pins offline:

| Setting | Resolution |
| --- | --- |
| Context budget | User pin → reported limit → **8192 fallback** |
| Maximum output | User pin → reported limit → **4096 fallback** |
| Reasoning support | User declaration → reported support |
| Effort levels | User pin → reported list → standard list |

When no other recognized context limit is reported, LearnHarness uses `max_model_len` from servers such as oMLX and vLLM for the context budget only. Reconnect to the same endpoint to refresh previously discovered limits; saved pins still win for models that remain listed.

Positive integer token pins are accepted, including small output limits; blank removes a pin. The editor labels reported, fallback, and pinned values. **These are request/compaction budgets, not commands to resize the backend's context.** Configure the server separately and match its active limits. Reconnecting prunes pins only to the resulting model IDs.

When a server lists a model's effort levels in `/models`, LearnHarness offers the recognized levels. It reads the formats used by OpenRouter, DeepSeek, Splash, 9Router, Vercel, Requesty, Hugging Face, NanoGPT, OpenCode Zen, Synthetic, Venice and Kilo. A server that reports reasoning without a usable list gets Pi's standard levels: minimal, low, medium and high. To load levels for an existing endpoint, open its row in **Settings → Providers** and click **Connect** at the same URL. Neither disconnecting nor re-entering an already authorized key is necessary. A saved effort that's no longer offered is shown and run at the supported level Pi selects, without rewriting the saved preference.

**Off** depends on what the server reports and how Pi sends the request:

- For ordinary OpenAI-compatible requests, Off sends `reasoning_effort: "none"` when discovery or a pin says it's supported. If Pi leaves out the thinking control, the picker says **server default**: the server may still think.
- When the model reports that thinking is mandatory, the picker hides Off if it has another recognized level to offer.
- On known hosts, Pi keeps its native thinking controls (such as DeepSeek's `thinking` toggle or OpenRouter's nested `reasoning.effort`) and its existing rules for omitting unsupported effort fields.

You can pick each model's levels yourself if the server does not report them accurately. Your choice replaces the reported list and counts as reasoning support unless you explicitly set **Reasoning effort: Not supported**. Include `off` in a pin for an ordinary OpenAI-compatible endpoint only if it accepts `none`. **Use reported** clears the level pin when you save, without clearing the model's other pins.

Reasoning support declares a capability; it does not enable execution. There is no model-name inference, Ollama preset, thinking-map/compatibility editor, or nonstandard-header editor.

## Images

All custom models are Vision-selectable; reported image-capable models appear first. Choose a backend that actually understands images.

Every custom-engine image-bearing request attempts delivery even when discovery omitted image support. This includes file reads, PDF pages, and visual previews. A request-local model allowance lets Pi encode images without changing the catalog's capability claims. Text-only servers may reject them; errors surface without silent text-only fallback. Payload delivery tests do not establish real-model image quality.

## Editing, credentials, and recovery

Nonsecret configuration lives in `settings.json.customProviders` (an array; a record written by the single-endpoint era is read as its `custom` entry). Saved keys live in `auth.json` beside an internal binding per endpoint. Authorization requires matching endpoint id, binding id, URL, and mode. A crash between auth/settings writes leaves the provider disabled rather than sending a key to a mismatched endpoint. Keyless also needs a valid nonsecret binding but never resolves a key. Missing private storage can initialize; malformed/unreadable storage fails closed without overwrite.

If authorization is interrupted, reload and explicitly reconnect. An environment key changing endpoints does not authorize a shadowed saved key for that new URL. Disconnect prevents a latent environment key from reviving the provider. These are crash/restart guards, not a power-loss/fsync transaction guarantee.

The endpoint migrated from the single-endpoint era keeps the id `custom`; added ones are `custom-<8 hex>`. **Disconnect forgets one endpoint** and leaves the others connected. Stale editor saves return **409**: reload and retry. Mutations preserve unrelated settings changes; failed edits do not claim success. Each new model operation resolves current endpoint, credentials, limits, and effort; in-flight requests keep their setup. Disconnecting/removing a model does not remap saved selections or rewrite history.

Discovery limits are **15 seconds**, **8 MiB**, and **10,000 models**; configuration bodies are bounded to **64 KiB**. Desktop capability/same-origin browser checks are not multi-user authentication.

## Pricing and older development configurations

Prices are **unknown/unpriced**, not $0—even for a local server. Internal zero rates are Pi-required placeholders; there is no rate editor. See [accounting](compaction-accounting.md).

The earlier unshipped `models.json` configuration is not read or migrated. Existing early development profiles need explicit endpoint configuration/reconnect and model reselection; files/history are not deleted or silently remapped.

## Maintainer entry points

- [`server/custom-provider.ts`](../src/server/custom-provider.ts): discovery/registration; [`custom-provider-http.ts`](../src/server/custom-provider-http.ts): HTTP revisions and mutation boundaries.
- [`custom-provider-auth.ts`](../src/server/custom-provider-auth.ts) and the [binding contract](../src/core/custom-provider-auth.ts): credential authorization and restart behavior.
- [`agent/models.ts`](../src/agent/models.ts): per-operation engine resolution and image allowance.

`tests/custom-provider-*.test.*` covers fake endpoints, binding/restart failures, concurrent editing, UI, and payload delivery—not backend installation or real-model capabilities.
