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
  `.md`).
- **Voice:** Kokoro male or female, or one of your cloned voices (below).
- **Let me review the script before it renders:** on by default. You see the outline and every line of narration,
  can edit lines or ask for changes, then press **Render**. Off, it writes, checks and renders on its own.

Making a video runs these steps, each shown with its time: script, narration, animation code, layout check,
rendering, joining audio and video, and captions. You can stop and try again from the progress screen. Most of the
time goes to the model writing the script and the animation code.

When it's ready, the video page plays it with chapters, a transcript that follows along, and downloads (MP4 with
burned-in captions, the `.srt`, and for full videos a copy without captions). From a full video you can make a short,
or practice what it covers.

## How scripts are written

The script writer teaches the way 3Blue1Brown does: a question first, intuition before notation, one small worked
example, and each step as the natural next question. Full videos go from simple to complex: the simplest complete
version first, then one layer at a time, ending on the fullest worked case and how it all connects. A clarity editor
reads every script aloud before anything is recorded and sends back any sentence a newcomer couldn't follow.

Narration is paced to **150 words a minute** for every voice, so a short has about 142 words and a full video about
150 words per minute of length.

The writer's and animator's instructions live in `src/agent/video/prompts/writer.md` and `coder.md`. Everything below
the `# Shorts only` heading applies to shorts only.

## Cloned voices

You can narrate in your own voice (or anyone's who agreed to it). Open **Settings → Voice**:

1. Download the voice tools when asked; the page shows how much it still needs (a few GB the first time).
2. Name the voice and upload a 10–60 second clip (mp3, wav or m4a), then save.

Only the voice's fingerprint is kept: the clip is deleted after processing, and nothing leaves your Mac. You can keep up
to 4 voices; deleting one deletes its fingerprint, so videos that used it can't be narrated again in it.
