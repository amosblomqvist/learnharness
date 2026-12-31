# TinyASR dictation models

LearnHarness can run speech recognition on the computer hosting its server with **TinyASR**, small speech models published by Telegram. It covers 55 of the languages in the dictation list, including Persian, Arabic, Hebrew, Hindi, Chinese, Japanese and Korean, which Parakeet does not recognize. Audio is sent from the browser to that server only.

TinyASR is off until you choose it under **Settings → Providers → Dictation**. Then choose the language you speak and press **Download**. Each download is 33–41 MB; related languages can share one. It is fetched from Hugging Face into `<learning data>/dictation/models/tinyasr-<languages>`, and the exact size and SHA-256 of each file are verified before it is used. The same settings cancel a download or remove an installed language.

TinyASR recognizes one language at a time and does not detect it. Speech in another language is left out of the text, so a recording that switches languages loses the parts in the other one.

Inference runs in the same isolated child process as Parakeet, as WebAssembly on one CPU thread; the child exits when idle. On a laptop with a Core i5-13500H, a recording takes roughly a quarter of its length to transcribe.

## Attribution and licensing

- [TinyASR models](https://huggingface.co/TelegramMessenger/TinyASR/tree/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239), pinned to revision `0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239`, are licensed under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0). LearnHarness does not modify the downloaded files.
- `src/server/local-stt/tinyasr.wasm` is the unmodified `web/tinyasr-relaxed.wasm` from the [TinyASR library](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) at commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (SHA-256 `02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d`), licensed under Apache 2.0. `web/build.sh` there builds it.
- Each download includes [Silero VAD](https://github.com/snakers4/silero-vad), licensed under the MIT License.

The library license is in `docs/licenses/tinyasr.txt` in the source and the `licenses/` resources directory in the packaged desktop app. These licenses are separate from LearnHarness's own license.
