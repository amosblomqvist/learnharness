# Story POC: explain a concept as a narrated short film

One concept ("why caches go stale") told in 92 seconds: voice, pictures that move on the spoken word, captions that highlight each word, then one check question. The live player and the MP4 come from the same drawing.

```sh
node build.mjs          # cache-story.html
node build.mjs --video  # and cache-story.mp4
node build.mjs --sheet  # one frame per second in .build/sheet, to review the story at a glance
```

| File | Job |
|---|---|
| `cache.story.js` | The narration. `{name}` marks a word so a picture can move when it is spoken. |
| `cache.art.js` | The picture, the moves tied to those marks, and the check question. |
| `player.js`, `player.html` | Shared player. `render(t)` draws any moment, for playback and for film frames. |
| `voice.py` | Pocket TTS, voice `michael`. |
| `build.mjs` | Voice, word times, page, film. |

**Runs only on brick for now.** Word times come from the aligner inside T3 Code's local speech files. A real feature needs its own copy.

**Not answered yet:** whether the tutor can write a good story by itself. This one was written and corrected by hand with a coding agent. Nothing is connected to LearnHarness.
