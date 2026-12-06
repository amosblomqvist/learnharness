# Videos

Just Learn Things turns what you've learned into narrated, animated explainer videos in the style of 3Blue1Brown:
a full landscape video, or a vertical short of about a minute. Everything is made on your Mac; only the model calls
go to your configured provider.

Videos need a Mac with Apple silicon. The first time, the app downloads about 2.1 GB of tools (Python, Manim,
ffmpeg and a voice model); the Videos form shows the progress.

## Make a video

Open **Videos → New**, or start from where the material is: the video button on a lesson, or **Make a video** on an
idea or a group in the knowledge graph.

- **Full video or Short.** A full video is landscape (1080p, 30 fps) and 5–30 minutes long. A short is vertical
  (1080×1920, 30 fps), about a minute, built around one idea; you can name the concept or let it pick the most
  exam-relevant one.
- **From:** lessons, fields or ideas from your graph, and your own notes, slides or papers (`.pdf`, `.pptx`, `.tex`,
  `.md`). A short can also start from its concept alone, with nothing here: it's then taught from well-established
  material, with no source to check it against, so the script review marks it and you should check its facts. A PDF
  of slides that build up a bullet at a time is read once per slide: a page whose text all reappears on the next page
  is skipped.
- **Voice:** Kokoro male or female, or one of your cloned voices (below).
- **Let me review the script before it renders:** on by default. You see the outline (each scene's core visual and
  the video's colour legend) and every line of narration with its planned beats, can edit lines or ask for changes,
  then press **Render**. Off, it writes, checks and renders on its own.

Making a video runs these steps, each shown with its time: script, narration, animation code, layout check,
rendering, joining audio and video, and captions. You can stop and try again from the progress screen. Most of the
time goes to the model writing the script and the animation code.

**Write scenes in parallel** (Settings → Models → Videos; on by default) makes the animation code step of a full
video faster. One call writes the code every scene shares (colours, and helpers for anything that appears in more than
one scene) and a plan for how the scenes fit together, while the narration is still being made. Then each scene is
written by its own call, up to 6 at once, and gets its own layout check, render check and screenshot reviews. Then the
scenes are joined into one file, which needs a clean layout check and a render of every scene. A scene that fails or
takes more than 20 minutes is tried once more on its own, and Stop stops every call. With it off, one call writes every
scene in turn and the whole file gets the screenshot reviews. Shorts are always written in one call.

Before any scene code is submitted, a layout check with no issues also renders the scenes at low resolution, so a scene
that would fail at the render step goes back to its coder at once. Every model call is retried once if it streams
nothing for 3 minutes. Each video's record keeps how long every model call and slow tool run took, with its tokens
(`timings` in `video.json`).

When it's ready, the video page plays it with chapters, a transcript that follows along, and downloads (MP4 with
burned-in captions, the `.srt`, and for full videos a copy without captions). From a full video you can make a short,
or practice what it covers.

## How scripts are written

The script writer teaches the way 3Blue1Brown does: a question first, intuition before notation, one small worked
example, and each step as the natural next question. Full videos come in four parts: a concrete **question**, the
**build** from the simplest complete version up one layer at a time, the fullest **worked example**, and a **wrap**
that asks the opening question again for you to answer from memory, then gives the one-sentence answer. One concrete
case carries the whole video; a common misconception is named and knocked down; a core idea gets a prediction
question, followed by a 3-second thinking pause before the answer. Sentences stay short (about 15
words) and each scene brings in at most one new term.

A short teaches **one idea**: the writer first writes the one sentence you should walk away with and keeps only what
builds it, with at most one new term and one formula. It opens on what its approach starts from (a question, a common
wrong belief, two cases, a surprising result…), builds in two or three steps, and runs straight into the answer, which
is that sentence: no prediction question and no thinking pause, so the picture keeps moving. It assumes nothing: every
fact the takeaway rests on is everyday knowledge or shown in the short, and a broad concept gets the one idea at its
heart, not an application that needs the whole topic first.

Every video also takes an **approach**, the route to its idea that fits that idea best: puzzle first, myth first,
side by side, chain of causes, invent it, push to the limit, result first, or one case then the rule. The standard
stays the same; the opening, the order of the steps and the ending follow the approach, so a learner's videos don't
all share one shape. Full videos keep their four parts, and their prediction questions vary in form: no question is
asked twice, and each answer gives its reason. The script review shows the approach above the outline.

Before writing, the writer sees your other recent videos: their approaches, opening and closing lines, and the
example each was built on. A new video takes a different approach from the last ones where another fits. One on a
topic you already have a video about never remakes it: it teaches another idea from the material that fits its
length, or the same idea by a different route on a different example, whichever teaches better (never a harder idea
just to be different). (A short made from a full video is meant to match that video, so the video it was made from isn't
counted.)

A clarity editor reads every script aloud before anything is recorded and sends back any sentence a newcomer couldn't
follow, any that is too long, any extra term or side fact, and any analogy that isn't matched up part to part. A line
a newcomer would still follow, but that could sound smoother, is left alone: there is always something to polish, and
every rewrite brings new lines to find fault with. It also listens for narration that sounds like a template: many
sentences opening with the same word, repeated "call this…" namings, bare one-word answers, the same question asked
twice, or steps skipped more than once, which means the example is too hard to show in the time. A short may not skip
a step at all (the idea is then too big for a minute), read a list of numbers aloud, or break a sentence with a
semicolon. The script is rewritten and read again until a read finds nothing to send back, at most three reads, and
the clearest version goes on. A rewrite keeps the script's checked numbers and is told every segment's word count, and
a script that breaks the format gets all its problems back at once, so one resubmit fixes them.

The writer also plans the picture: each scene has one core visual that stays on screen, every cue in the narration
has a beat saying what changes on screen at that word (at most about 30 words apart, 20 in shorts), and a colour
legend keeps each symbol or idea in one colour for the whole video. The animation code fires each beat on its cue
word, and the layout check reports any beat that comes late.

Narration is paced to **150 words a minute** for every voice, so a short has about 125 words and a
full video about 150 words per minute of length. The voice reaches that pace with its own speed setting (Kokoro's speed,
the cloned voice's speaking rate) rather than by stretching the audio afterwards, which keeps its intonation; only a
miss of more than 8 % is stretched. Kokoro speaks a few sentences at a time instead of one, so a sentence's tone
follows from the one before it. The default voice is Kokoro's female voice (`af_heart`), its best-rated one.

Every piece of speech is set to the same loudness before the pieces are joined, and the finished narration is brought
to −16 LUFS, so the volume doesn't jump from sentence to sentence. A cloned voice is generated a sentence at a time and
each take comes with its own room sound (a low rumble, a haze between words), so every take's background is brought
down to one quiet level and the rumble is cut: the background doesn't change from sentence to sentence. Each take is
cut 0.15 s after its speech ends, as Kokoro's are, and the pauses between sentences are set to about 0.3 s in a short
and 0.4 s in a full video (the model left up to a second of its own).

The writer's and animator's instructions live in `src/agent/video/prompts/writer.md` and `coder.md`. Everything below
the `# Shorts only` heading applies to shorts only.

## Cloned voices

You can narrate in your own voice (or anyone's who agreed to it). Open **Settings → Voice**:

1. Download the voice tools when asked; the page shows how much it still needs (a few GB the first time).
2. Name the voice and upload a 10–60 second clip (mp3, wav or m4a), then save.

Only the voice's fingerprint is kept: the clip is deleted after processing, and nothing leaves your Mac. You can keep up
to 4 voices; deleting one deletes its fingerprint, so videos that used it can't be narrated again in it.
