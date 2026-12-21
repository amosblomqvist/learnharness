# Visualizations from selected text

Select settled tutor text in a teaching or practice session and choose **Create visual** beside **Ask** and **Cite**. Generation starts immediately using the configured **Vision** model. The model chooses from the available renderers:

- SVG for static diagrams.
- Self-contained HTML, SVG and Canvas for interactive widgets.
- Python Matplotlib for plots, saved as PNG.
- Manim Community for short mathematical animations, saved as MP4.

The result appears after the paragraph/block where the selection ends, in an initially expanded **visualization** disclosure. The arrow collapses or expands it. Results, selected-text anchors, source code, token usage and disclosure state persist with the session. Cancel stops generation; Retry is available after cancellation or failure. Download visual and Download source export the rendered artifact and its code. Animations have playback controls and do not autoplay.

This invokes the application's own renderers, not private ChatGPT or Claude UI tools. Hosted model calls still consume the selected provider's quota. Rendering itself is local. Visualizations are attached artifacts, not new tutor turns; they do not advance the lesson or feed into graph extraction.

## Optional Python setup

From a source checkout, with Python 3.11+ available:

```sh
npm run visuals:setup
```

This creates `.visual-python/` in the checkout and installs the pinned Matplotlib and Manim Community releases. It does not change global Python packages. Manim Community is the maintained community fork of 3Blue1Brown's original project; ManimGL scripts are not interchangeable with it.

Manim needs native Cairo/Pango support and FFmpeg. On macOS these can be installed with `brew install cairo pango pkg-config ffmpeg`. A LaTeX installation is optional for `MathTex`; generated scenes are instructed to use text/shapes when LaTeX is unavailable. See [Manim installation](https://docs.manim.community/en/stable/installation.html) and [Matplotlib installation](https://matplotlib.org/stable/install/index.html).

To use an existing environment (also the packaged-desktop setup), set `LH_VISUAL_PYTHON` to its absolute Python executable path before starting LearnHarness. `LH_VISUAL_FFMPEG` can override the FFmpeg executable. Model turns never install dependencies. Without Python configuration the model can still choose SVG and, when the browser helper is available, HTML widgets. Invalid configured executables and render failures surface as errors rather than successful placeholders.

If pip downloads are slow and uv is available, the equivalent installation after creating the environment is:

```sh
uv pip install --python .visual-python/bin/python -r scripts/visuals/requirements.txt
```

## Execution and persistence

Python execution is an explicit local capability: configuring/installing the renderer permits model-authored Python to run as the server's OS user. Temporary working directories, stripped credential environment variables, process-group cancellation, time limits, source/log limits and output-size checks are **not an OS filesystem/network sandbox**. Run the server under an appropriately restricted account or container if stronger isolation is required. The model is instructed to use only its workspace and not access the network or other files.

HTML widgets run in an opaque-origin `allow-scripts` iframe. Their served document has a restrictive CSP: no network, external scripts, parent access, forms, storage or top-level navigation. Browser checks catch runtime failures; model inspection of static previews and an animation's last frame does not prove mathematical correctness or validate every intermediate animation frame.

Versioned artifact records are stored under `LH_DATA_DIR/visualizations/<chat-id>/`. They have separate files to avoid racing transcript writes and are removed when the owning chat is deleted. A server restart turns interrupted work into a retryable error. Browser disconnection does not cancel a running generation. Each data profile still needs one server owner.
