# TinyASR dictation models

LearnHarness can run speech recognition on the computer hosting its server with **TinyASR**, small speech models published by Telegram. It covers 55 of the languages in the dictation list, including Persian, Arabic, Hebrew, Hindi, Chinese, Japanese and Korean, which Parakeet does not recognize. Audio is sent from the browser to that server only.

TinyASR is off until you choose it under **Settings → Providers → Dictation**. Then choose the language you speak and press **Download**. Each download is 33–41 MB; related languages can share one. It is fetched from Hugging Face into `<learning data>/dictation/models/tinyasr-<languages>`, and the exact size and SHA-256 of each file are verified before it is used. The same settings cancel a download or remove an installed language.

TinyASR recognizes one language at a time and does not detect it. Speech in another language is left out of the text, so a recording that switches languages loses the parts in the other one.

Text appears in the message box while you speak, about a second behind on a laptop with a Core i5-13500H. The unfinished sentence is rewritten as more of it is heard. You can type elsewhere in the box meanwhile. If you change the unfinished sentence itself, your version stays; when the sentence ends, the words you had not seen yet are added at the end of the box. **Esc** removes the recording's text except what you changed, and undo treats a recording as one step. Side chats and questions shown by a plugin receive the text after you stop.

Inference runs in the same isolated child process as Parakeet, as WebAssembly on one CPU thread, which stays mostly busy while you speak; the child exits when idle. If live recognition fails during a recording, the finished sentences stay and the rest is transcribed after you stop. If that fails too, the unfinished sentence is removed.

## Attribution and licensing

- [TinyASR models](https://huggingface.co/TelegramMessenger/TinyASR/tree/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239), pinned to revision `0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239`, are licensed under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0). LearnHarness does not modify the downloaded files.
- `src/server/local-stt/tinyasr.wasm` is the unmodified `web/tinyasr-relaxed.wasm` from the [TinyASR library](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) at commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (SHA-256 `02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d`), licensed under Apache 2.0. `web/build.sh` there builds it.
- Each download includes [Silero VAD](https://github.com/snakers4/silero-vad), licensed under the MIT License.

The library license is in `docs/licenses/tinyasr.txt` in the source and the `licenses/` resources directory in the packaged desktop app. These licenses are separate from LearnHarness's own license.
