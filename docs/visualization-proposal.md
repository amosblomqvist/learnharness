# Proposal: offer a visual when it will explain more than prose

The tutor can suggest a visualization without generating it or loading a visualization tool schema into its context. A small `<visualize>description</visualize>` tag becomes a **Visualize** button after the message settles. The learner decides whether to spend a Vision-model call. Selecting arbitrary tutor text still exposes **Create visual** beside **Ask** and **Cite**.

Clicking either action uses the existing renderer workflow and places the result inline in a collapsible **visualization** disclosure. It supports cancellation, retry, persistent collapse state, and source/artifact downloads. Videos have playback controls and do not autoplay. Tags are accepted only in canonical tutor prose; code examples, comments, and user messages cannot authorize generation.

## What these captures demonstrate

These are **scripted proposal fixtures**, not private learner sessions or examples of live model quality. The lessons and renderer sources are original, curated examples. A loopback OpenAI-compatible fixture returns prescribed `render_visual` and `finish_visual` calls. The application then performs the real rendering, preview-processing, persistence, HTTP serving, and UI updates. The capture runner asserts that no provider request occurs before a click. No subscription provider is called.

The PNG screenshots and GIFs below come from LearnHarness. Animation GIFs sample the actual rendered video inside the application. The derivative GIF is a sequence of the actual selection toolbar and completed plot screenshots. The screenshots show real app controls; the scene source is available in [`scripts/visuals/demos`](../scripts/visuals/demos). The examples use original mathematical animations in the explanatory tradition of 3Blue1Brown; they do not copy its videos, narration, artwork, or music.

### 1. Derivatives: average rate approaches local rate

For a quadratic, the secant slope is `2a + h`; as `h` shrinks, it approaches `2a`. A Matplotlib plot separates the geometric tangent from the limiting slope calculation. This example exercises the selection action.

![Create visual beside Ask and Cite](assets/visualization-proposal/selection-toolbar.png)
![Derivative plot selected from tutor prose](assets/visualization-proposal/derivative.gif)

### 2. Nonlinear shear: a warped grid with unchanged area

The map `(x,y) → (x,y + 0.5 sin x)` slides vertical strips without changing their dimensions. Its Jacobian determinant is one, so area stays unchanged even though horizontal lines bend.

![Tutor-suggested Visualize button](assets/visualization-proposal/warp-suggestion.png)
![Nonlinear grid transformation inside LearnHarness](assets/visualization-proposal/warp.gif)

### 3. Triangular sum: two copies make a rectangle

Two copies of `1 + 2 + … + n` rearrange into an `n × (n+1)` rectangle. With five rows, thirty dots form five rows of six; one triangle has fifteen dots.

![Dots rearranged to explain a triangular sum](assets/visualization-proposal/sum.gif)

### 4. Distributivity: partition the same area

Ten unit squares first form `2 × (3+2)`, then move into groups of six and four. No square is created or removed. The rearrangement explains `a(b+c) = ab + ac` as a change in grouping.

![Area partition explaining distributivity](assets/visualization-proposal/distributivity.gif)

### 5. Matrix and determinant: transform the basis and the area

The matrix `[[2,1],[0,1]]` maps a unit square to a parallelogram with area two. Its columns specify the transformed basis vectors, and its determinant gives the signed area scale.

![Matrix transformation and area scaling](assets/visualization-proposal/matrix.gif)

## Reproduce without touching teaching data

```sh
npm run plugins:setup
npm run visuals:setup
npm run build
npm run visuals:proposal
```

The capture command requires the browser helper installed with the checkout and FFmpeg on PATH. It always creates a new `lh-visual-proposal-*` directory under the OS temporary directory. It overrides `LH_DATA_DIR`, `LH_AUTH_FILE`, and `LEARN_HOME`, hides inherited provider keys, and configures only its local scripted endpoint. It does not import or modify a personal profile. Source/artifacts and the capture manifest remain in that disposable directory for inspection; screenshots, GIFs, and a request-count report are written under `docs/assets/visualization-proposal/`. Stop the command before deleting its temporary directory.

The app's normal production configuration still uses the learner's selected Vision model when a button is clicked. These fixtures demonstrate the workflow and visual possibilities, not a guarantee of model correctness. Python execution retains the documented [local execution boundaries](selection-visualizations.md#execution-and-persistence).
