# Language Learning

Language Learning is one plugin with two parts:

- **Text-to-speech** (`src/speech/`): listening and dialogue questions. Read [src/speech/README.md](src/speech/README.md).
- **Language repository** (`src/repository/`): language sessions that record the words and phrases a learner shows. It also holds the typed task, the lesson summary card, the practice drills and the word page on Home. Read [src/repository/README.md](src/repository/README.md).

Which languages are supported, and how each one is handled: `docs/language-support.md` in the repository.

It is a Core plugin, off until you enable it in **Settings → Core plugins**. Its id is `language-learning`. Its files live in `<learning data>/core-plugin-data/language-learning/`.

The plugin has one settings page: the languages and **Generate pronunciations automatically**, then speech (provider, API key, listening and dialogue questions), then the share of reviews you aim to remember, then **Reset to defaults**. Reset restores the choices and limits (including turning automatic pronunciations off) and keeps the languages and the key.

While no language is listed, the sidebar has a **Language Learning** button (`src/setup.ts`). It asks for the languages, then in one dialog for the ElevenLabs API key and the listening voice, which can be left for later.

The speech part hands the repository's word page its player, its single playback slot and its "can speak this language" check (`src/main.ts`), so a Play on the page stops any other playback of the plugin.

A pronunciation request sends the word, its meaning and up to two of the learner's sentences to the model pinned as extractor. Use the word panel or opt in to filling missing pronunciations after a lesson is processed. **Process now** on the Words page also calls models: it runs extraction on the language chats and then the assessments that are due.

The language sessions sit in one **Languages** group in the sidebar. The prompt pieces are in `src/prompts/`; `tests/prompts.test.ts` and `tests/code-strings.test.ts` pin their text and the model-facing strings in the code.

Tests: `npm test` runs every test under `tests/`: the top-level tests, `tests/speech/` and `tests/repository/`, whose folders follow those of `src/repository/`.
