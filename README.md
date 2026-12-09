<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lh_banner_dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/lh_banner_light.png">
    <img src="docs/assets/lh_banner_light.png" alt="LearnHarness" width="640">
  </picture>
</p>

<p align="center"><strong>An agent harness for learning.</strong></p>

<p align="center">
  <a href="https://learnharness.ai">Download</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/MrJoelao/learnharness/issues">Issues</a> ·
  <a href="https://discord.gg/5tCHHQEB2e">Discord</a>
</p>

> [!NOTE]
> ### LearnHarness Fork (v0.8.1)
> This is an independent fork of [LearnHarness](https://github.com/amosblomqvist/learnharness).
>
> **Why this fork?**
> This fork combines new features I added myself alongside several valuable contributions taken from community pull requests:
> - **Added Features:** Hierarchical folders and subfolders for organizing chats and study sessions.
> - **Integrated Community Pull Requests:** Archive redesign, session notes panel with live math, study time tracking, session documents and references, Hallmark design harmonization, flashcard refinements, and expanded keyboard shortcuts.
>
> **macOS Build Notice (Unsigned):**
> macOS builds (`.dmg` and `.zip`) are **unsigned and not notarized** because I am not an Apple Developer and do not pay the annual Apple Developer subscription fee.
> - To launch the app on macOS, **right-click (or Control-click)** `LearnHarness-forked.app` in Finder and select **Open**, or run in Terminal:
>   ```bash
>   xattr -cr /Applications/LearnHarness-forked.app
>   ```
>
> **Data Loss Disclaimer:**
> Because this version introduces extensive new functionality and merges multiple contributions, **the author takes no responsibility or liability for any data loss, corruption, or alterations**. Please keep regular backups of your local data directory.

LearnHarness uses AI agents to plan and teach lessons from your current understanding to your goal. It builds a detailed picture of what you understand and how you reason. That picture is updated as you learn.

Instead of just giving you an explanation, it uses your answers and thinking to decide what you need next. Teaching builds understanding one reasoning step at a time. Practice makes it usable. A persistent knowledge graph carries it across sessions.

![LearnHarness teaching session](docs/assets/teaching-session.png)

## How it works

1. **Measure.** Before teaching, the agent finds where your understanding ends on each part the lesson depends on. Your answers, confidence, and thinking show it where to start.
2. **Plan.** It works out a dependency map from that starting point to your goal. You can see the plan, and the lesson adapts when your understanding turns out different.
3. **Teach.** Each step builds on something you already understand, and each step is checked. Confusions are repaired before anything is built on them. The aim is for the goal to feel obviously true, not merely familiar.
   How it teaches is up to you: pick a **teaching style** card before you start. *Socratic* (predict, learn, check) is the original method, *Guided lesson* explains with an example before asking anything, and *Worked examples* walks through solved problems and then leaves more and more steps to you. The **+** card creates your own style from plain instructions.
4. **Practice.** Separate sessions pose varied problems that require the right knowledge to come to mind without being named first. Problems and hints adapt to your reasoning.

**Personal instructions.** Settings → Agent has one free-text field added at the end of the tutor's instructions, in teaching, practice and side questions. Use it to correct a mistake the AI keeps making.

**Think out loud.** The thinking fields let you explain your reasoning, uncertainties, and reactions in your own words. This is how the agent gets a detailed picture rather than just a record of right and wrong answers. You can type or use dictation.

**Bring your files.** In the desktop app, attach PDFs, photos, or any other file with the paperclip, or drag them in. The file stays where it is: the message carries its path, and the agent reads it from there.

The agent can also research questions in the background, show your own images in the lesson and mark them up with arrows and labels (including figures it crops straight out of your PDFs, such as lecture slides), and build interactive widgets right in the lesson: a process you can step through, a simulation, or a chart you can explore.

## Knowledge that carries forward

What you are taught accumulates as propositions and reasoning chains: individual claims and the premises that lead to them. The graph shows this structure, with links back to the source sessions. You can also import notes.

Future teaching sessions can read the graph instead of starting from scratch. Practice sessions can draw their material from it. It stores the ideas and their connections, not ratings of your ability.

![LearnHarness knowledge graph](docs/assets/knowledge-graph.png)

## Download and get started

**[Download from learnharness.ai](https://learnharness.ai)** · [GitHub Releases](https://github.com/MrJoelao/learnharness/releases)

- **macOS (Apple Silicon):** DMG, unsigned and not notarized (see the macOS notice above to open it the first time). Drag the app to Applications. Only Apple Silicon (arm64) is supported; Intel Macs are not.
- **Windows (x64):** run the installer. It is currently unsigned; Windows may show an “unknown publisher” or SmartScreen warning.
- **Linux (x64):** make the AppImage executable and open it, or install the Debian/Ubuntu `.deb`.

Choose your models, then start a session with what you want to understand. You can use provider API keys, supported subscription connections in the desktop app, an installed [Claude Code CLI](docs/claude-code.md), or a [custom OpenAI-compatible endpoint](docs/custom-providers.md), including a local model server. Dictation supports cloud services, a custom transcription server, and on-device Parakeet with an explicitly downloaded speech model. Web search uses separate service keys. Web research can use a Tavily, Brave, Exa, Firecrawl, or Ollama key in Settings → Providers → Search. Ollama search uses its hosted service, not a local model server.

Installing plugins from the plugin store needs Node.js and npm. On Windows they must be on the PATH that LearnHarness starts with; a version manager that sets PATH only inside a terminal is not seen.

See [Getting started](docs/getting-started.md) for model setup, dictation, files, and notes imports, and [context, caching, and costs](docs/compaction-accounting.md) for advanced cache preferences.

Windows and Linux support in-app updates. On macOS the app tells you when a newer version exists; download it from [GitHub Releases](https://github.com/MrJoelao/learnharness/releases).

## Your keys, your data

- **Your keys and models.** No LearnHarness subscription or markup. Billing depends on your provider, CLI configuration, subscription, or local setup. The live cost meter estimates known API costs, not subscription, CLI, or custom-endpoint charges.
- **Local storage.** Your chats, graph, settings, and API keys live on your machine. Learning records are plain files you can inspect.
- **External services.** Models run through your configured providers. Model requests send the context needed for the task; web research and dictation also contact external services. Local storage does not mean offline processing.
- **Inspectable behavior.** System prompts are visible and editable. The app is open source under the AGPL-3.0 license.

## Development and support

```bash
npm ci
npm run plugins:setup
npm run dev        # http://localhost:3000
npm test           # fixtures and fake providers
```

See the [documentation index](docs/README.md) for all guides, [development](docs/development.md) for setup and checks, [architecture](docs/architecture.md) for the runtime, [keyboard shortcuts](docs/keyboard.md), [themes](docs/themes.md) for the theme file format, and [desktop builds and releases](docs/desktop-release.md).

For trusted local plugins, start with the [authoring guide and capability map](docs/plugin-authoring.md). It links the question, practice-problem, submission, view-context and UI contracts. Use [`examples/plugins/`](examples/plugins/) for small runnable templates, [`plugins/`](plugins/) for feature source projects, and the [host architecture](docs/plugin-architecture.md) for internals.

Questions, bug reports, and feature requests: [GitHub Issues](https://github.com/MrJoelao/learnharness/issues).

Security vulnerabilities: report privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## License

[AGPL-3.0](LICENSE)

The app is free and open forever. If we ever charge for anything, it will be for convenience — managed keys, hosting — never for features you can run locally.
