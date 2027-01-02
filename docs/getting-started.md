# Getting started

Download LearnHarness from [learnharness.ai](https://learnharness.ai) or [GitHub Releases](https://github.com/amosblomqvist/learnharness/releases). For running from source, see [Development](development.md).

## Connect models

Open **Set up your providers** above the composer, or go to **Settings → Providers**. Both show the same connection options:

- **Subscriptions:** ChatGPT, GitHub Copilot, and Grok use their respective sign-in flows and account limits. They do not fall back to API-key billing.
- **External CLI:** install and sign in to [Claude Code](claude-code.md) or [Antigravity](antigravity-acp.md) separately, then turn on the connection. For Claude Code, LearnHarness checks the version, not whether you are signed in; the CLI controls routing and billing.
- **Model API keys:** use **+ Add a provider** to add a key billed by that provider, or pick **[Custom endpoint](custom-providers.md)** to connect an OpenAI-compatible server. LearnHarness does not install or download models.

For a direct Anthropic connection with an [organization-scoped API key](https://platform.claude.com/docs/en/manage-claude/api-keys#select-a-workspace), set `ANTHROPIC_WORKSPACE_ID` in the LearnHarness server environment to the workspace ID shown in Claude Console. An existing `ANTHROPIC_WORKSPACE_ID` entry in `auth.json` also works if the environment doesn't set it. For a workspace-scoped key, leave it unset unless it matches that key's workspace. LearnHarness adds the workspace header only to direct Anthropic API-key requests, not to gateways or sign-in traffic.

The setup dialog stays on Providers while you configure a connection. Once models are available, press **Next**, choose **Strong**, **Cheap**, and **Vision**, then press **Save models**. If all three are already saved, **Done** closes provider setup. You can also choose these models in Settings. There are no factory model selections. New sessions start with Strong; background roles use their assigned slots or role overrides. A model selected inside an existing session belongs to that session and does not change background-role choices.

If a model search has no matches, use **Refresh** under the no-match message to explicitly check Pi for new models from supported, configured API-key providers. The same refresh is available under **Settings → Agent → Model catalog**. It does not run automatically.

In the desktop setup dialog, a connected ChatGPT account can still have an unavailable model catalog. If setup reports that error, use **Retry** to reload the catalog once the connection recovers.

For optional web search, use **Settings → Providers → Search → + Add a search provider**. Click a saved key's masked field to replace or delete it. Keys supplied through the environment are read-only here. Under **Settings → Agent → Search engine**, Automatic uses the first configured service in this order: Tavily → Brave → Exa → Firecrawl → hosted Ollama → DeepSeek Search. Select a specific engine to use only that service. Research can still fetch known URLs without a search key.

To use DeepSeek Search, enter a [DeepSeek API key](https://platform.deepseek.com/api_keys) in its Search row, even if you already configured a DeepSeek model. Queries go to DeepSeek, which [charges your account for each successful search with results](https://api-docs.deepseek.com/guides/search/#billing). The app's model usage totals do not include these search fees. Dictation has its own engine selection below.

## Start a session

Choose **Teach** and describe what you want to understand. The agent probes your starting point, presents a plan, and teaches through explanations and checks. Reply naturally to accept or revise the plan.

Use the thinking fields to explain your reasoning, uncertainty, or reaction—not only your selected answer. You can type or dictate. Your confidence is self-reported, not an independent assessment.

Choose **Practice** for problems rather than a lesson. Start from selected graph material or describe material directly. Submit your thinking as you work; the model's committed solution is revealed when the problem concludes. Use **Next problem** when ready to continue.

Sessions are saved locally, including earlier messages when context is compacted. The [keyboard guide](keyboard.md) covers submission, focus, question controls, and cancellation.

To file a session without dragging, right-click it in the sidebar and choose **Move to folder…**. This option appears when you have at least one folder. Search for a folder by name or choose one from the list. Choose **Top level** to move the session out of all folders. This changes where the session is listed, not its contents.

To save a readable transcript, right-click a teaching or practice session in the sidebar and choose **Export as Markdown**. The export includes recorded learner answers, thinking (including reading notes and practice working), offered and selected question options (and any written Other answer), self-reported confidence when available, and the correct options, explanations, or reference answers revealed after submission. Session and message times use the server's local time zone (your machine in the desktop app), with a numeric UTC offset and seconds precision. It does not include model reasoning, image attachments, or separate side-question conversations. Option letters and chosen or correct markers stay inline with ordinary text. They appear above labels that begin with a blank line, a pipe (`|`), or a Markdown block such as a code block, a table, or a footnote definition. They also appear above a label if adding the markers inline would turn its text into a table. Older sessions may not have all these fields. Review the transcript for private information before sharing it.

## Dictation

Choose an engine under **Settings → Providers → Dictation**. Existing Deepgram setups continue to work without changing settings; otherwise choose an engine explicitly, even if you already have API keys for other services.

| Engine | Setup and audio processing |
| --- | --- |
| Deepgram | Add a [Deepgram API key](https://console.deepgram.com/) with the **Member role or higher** and choose a language. Audio streams directly from the browser to Deepgram using a [short-lived token](https://developers.deepgram.com/reference/auth/tokens/grant). A `403` while obtaining a token may mean the key's role is insufficient. |
| Parakeet (on-device) | Click **Download** to install the [speech model](parakeet-model.md) (about 670 MB). No API key or bundled model; recognition runs on the machine running LearnHarness and automatically identifies one of 25 European languages. The model can be removed from the same settings. |
| Custom transcription server | Enter the full OpenAI-compatible API base URL (for example `http://localhost:8000/v1`), model name, and optional API key. LearnHarness sends audio to `<base URL>/audio/transcriptions`. Localhost is the machine running LearnHarness, not necessarily your browser's machine. Changing the base URL clears the transcription server key. |
| OpenAI | Add an OpenAI API key or reuse your existing OpenAI model key. Audio is sent to OpenAI. |
| Groq | Add a Groq API key or reuse your existing Groq model key. Choose a Whisper model. Audio is sent to Groq. |

Use the microphone or **Mod+D** to start and stop. Review the text before sending. **Esc cancellation discards the pending transcript**; stop normally to keep it. For Deepgram, **Dictation language** offers its supported regional choices and **Multilingual** recognition. OpenAI, Groq and custom servers receive a generic language hint (for example English rather than British English); **Automatic** sends no hint, and support depends on the model or server. Switching engines retains your saved language choice. Parakeet selects its language automatically. Engines other than Deepgram transcribe the recording after you stop, with a ten-minute recording limit. The selected engine is checked before capture starts. No recording silently falls back to another engine. If the engine isn't ready, **Set up dictation** opens with the same controls as **Settings → Providers → Dictation**. Choices are saved as you make them. Once the engine is ready, press **Done**, then press Dictate again to record. A Parakeet download continues if you close setup. Other failures show a short notice above the input until you dismiss it or try again. If transcription fails during a send, the send stops and the error and existing draft remain; already finalized Deepgram words are kept.

For custom transcription servers, LearnHarness removes one leading Qwen3-ASR metadata prefix such as `language Russian<asr_text>`, using Qwen's exact language names (or `None` for silence). The rest of the transcript is left unchanged. This works with model aliases, but a custom server returning text that literally starts with the same exact prefix will also have it removed.

## Use local files in a session

In the desktop app, use the paperclip's **Files** or **Folder** choice, or drag files/folders into the content area, to insert their local paths. Files supports any file type and multiple selections; Folder attaches one directory path, including an empty folder, without expanding or reading its contents. Newly picked or dropped known folders get a trailing directory separator so their Folder icon survives saved messages and reloads; files stay unchanged. Older unmarked paths are not retrospectively classified. The agent can then locate/read supported content on the machine running LearnHarness under the existing file-access guards; attaching a path does not grant permissions. This is **not an upload**: originals stay where they are. Ordinary browsers cannot expose these local paths through the picker or drag-and-drop; you can paste a full path instead.

When the teacher reads an image, open its **READ** trace to see a small preview once the result is saved. Click the preview to open the same full-size viewer used for pasted images. After clicking the READ trace, with its summary focused, use Down and Up to move between the summary and previews, then Enter or Space to open a focused preview. Close the viewer with **Esc** or its X. This works in older chats that already have stored image attachments, even if the original files have moved.

The teacher can also show a local raster image inline or request an annotated visual based on it. It can also annotate a figure on a page of a local PDF, such as a diagram on a lecture slide: the visual maker crops the figure from that page itself, so you don't have to screenshot it. Displayed/annotated pictures are saved as session-owned snapshots, so those saved results no longer depend on the original file. This does not snapshot every file attachment. Offline regression tests cover snapshot/payload behavior, not the quality of model-generated annotations.

File tools are read-only but have broad filesystem access under the server's user; they are not confined to a selected folder. The sensitive-path guard blocks known credential/private locations, not all sensitive content. Review what you make available: file content read by an agent may be sent to its configured model provider. See [file-access boundaries](architecture.md#file-access-and-external-services).

## Extract into the graph

For lessons, attach material to a session instead. Use the graph's **Extract files… → Files** or **Folder** picker for Markdown, plain text, or PDFs. This is a separate import flow, not the session's path attachments. Extract files accepts `.txt`, `.md`, `.markdown`, `.rst`, `.org`, `.adoc`, `.tex` and `.pdf` (any letter case); other extensions are turned away with a short message. Each supported file is uploaded for processing; folders organize imported sources.

In **Chains**, use a folder row's **New subfolder** button to name a child folder. Press Enter to create it or Escape to cancel. Drag sources or folders into the hierarchy to reorganize them. These folders are shared with the session sidebar; they do not move your original files or duplicate graph nodes.

- Files are limited to **25 MiB each**. Up to three are sent at once. Cancel a **Waiting** file in the import list to skip it before upload. **Running** means the file has been sent. Once its extraction appears under **Background agents**, stop it there. Stopping does not undo work already saved: a stopped or partly imported file shows **Failed** with details, and is not retried automatically. You can close the finished list without losing its errors or notices.
- Within the accepted extensions, PDFs are recognized by their `%PDF-` header and converted locally, without OCR. Image-only pages are skipped and counted; scanner text can be inaccurate. Check the import's notices.
- Other files are read as UTF-8. A zero byte in the first 8 KiB causes rejection before source registration or model calls. This catches many binary files renamed to `.txt`, but is not complete binary detection; UTF-16 text is not decoded correctly and is often rejected. Save text as UTF-8.
- Imported text then goes through model-based proposition/chain extraction. Local PDF conversion does not make the whole import offline.
- Completed chunks survive later failures. Retry is explicit and reprocesses the file; unchanged content is not automatically skipped. The file queue does not survive a page reload.

The graph stores propositions and reasoning chains with source provenance, **not mastery scores**. A proposition's presence is not proof that you understood or retained it. Automatic session extraction can be disabled independently of graph rendering.

## Data, privacy, and usage

Chats, graph records, settings, and credentials live on your machine. Packaged desktop data normally lives under:

| OS | Learning-data folder |
| --- | --- |
| macOS | `~/Library/Application Support/LearnHarness/data` |
| Windows | `%APPDATA%\LearnHarness\data` |
| Linux | `$XDG_CONFIG_HOME/LearnHarness/data`, or `~/.config/LearnHarness/data` |

API-key files sit beside `data`, not inside it. They are plaintext with restrictive file permissions, not an encrypted vault. Keep complete profiles private; do not share credential files or raw debug captures in bug reports.

### Back up or move an installation

The reliable backup or one-time migration is a whole-profile copy while LearnHarness is closed. In the packaged desktop paths above, the profile is the `LearnHarness` folder containing `data/`; credential files sit beside `data/`.

The learning record lives in `data/`:

- `data/chats/`: saved teaching and practice sessions, including delivered artifacts.
- `data/graph/`: proposition and reasoning-chain ledgers, extraction provenance and coverage, imported-note bookkeeping, and graph layout state.
- `data/settings.json`: product preferences. `data/prompts/`, `data/themes/`, `data/plugins/`, and `data/core-plugin-data/` hold customizations and plugin state when present.
- `data/jobs/`: background-work records. Delivered artifacts also appear in their sessions.

`auth.json` and subscription credential JSON files are plaintext credentials. Keep profile backups on encrypted media or in an encrypted archive. If you do not need to preserve keys, omit credential files and sign in again on the new machine. Revoke old API keys before wiping or giving up the old machine. Caches, logs, debug captures, downloaded model assets, and model catalogs can be recreated or downloaded again.

To move to a new machine:

1. Quit LearnHarness on both machines.
2. Copy the whole `LearnHarness` profile folder from the old machine into encrypted storage.
3. Install LearnHarness on the new machine and quit it if it opened. If a `LearnHarness` profile already exists there, rename it instead of overwriting it.
4. Place the copied profile at the path shown above for the new machine's OS.
5. Start LearnHarness and verify your sessions, graph, and settings. Re-authenticate subscription connections if prompted.
6. Delete the renamed destination profile only after the moved copy checks out.

This is a replacement, not a merge or sync. If both machines created sessions since the last copy, there is no supported way to merge the profiles. Keep both profile copies separate and choose the copy you intend to keep. **Export as Markdown** in a session's context menu produces a readable transcript only; it is not restorable and does not include the graph, settings, or credentials.

In a development checkout, `data/` and `auth.json` default to the repository root unless `LH_DATA_DIR` or `LH_AUTH_FILE` selects another location.

**Local storage does not mean local-only processing.** Configured models, subscription/CLI services, web research, and dictation can receive content. A local custom model is a separate setup choice, not an offline guarantee for other enabled services.

Click the context/cost row beneath the composer for Session stats. Dollar figures estimate known API costs; subscription, CLI, and custom-endpoint usage are not treated as free. See [context, caching, and costs](compaction-accounting.md) for the details.

Packaged apps support updates under **Settings → General**. Development builds do not run the updater. Report problems through [GitHub Issues](https://github.com/amosblomqvist/learnharness/issues), with reproduction steps and the app/OS version rather than private learning records or keys.

## Linux display problems

If the desktop window flickers, shows blank or shifted bands, or stops redrawing, try launching with hardware acceleration off. This may help with GPU or compositor problems, but it is not a confirmed fix. Quit LearnHarness completely before each attempt: a second launch just focuses the existing window.

From a terminal, run one of these commands. For AppImage, replace the example path with the path to your downloaded file.

```sh
LH_DISABLE_GPU=1 "/path/to/LearnHarness.AppImage"
LH_DISABLE_GPU=1 learnharness  # .deb install
```

Without setting `LH_DISABLE_GPU`, you can also pass Chromium's `--disable-gpu` after the executable name (for example, `learnharness --disable-gpu`). In a Wayland session with XWayland available, separately try `--ozone-platform=x11` to use XWayland instead of native Wayland. Either launcher accepts these switches.

Turning off hardware acceleration can make the graph and scrolling slower. `LH_DISABLE_GPU=1` also works for desktop launches on macOS and Windows; it does not change any saved settings.
