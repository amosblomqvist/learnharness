<!-- With "Write scenes in parallel" on (full videos only), each role's section below is added after coder.md. -->
# The shared part

## This run: the shared part

This video's scenes are written at the same time, each by its own coder, who sees the whole script but writes only its own scene class. You go first: you write the code every scene shares and a plan that keeps the scenes consistent with each other. You write no scene. The rest of this prompt is what the scene coders follow, so write helpers they can use as they are.

- `write_shared(code, plan, test)`: `code` goes into the scene file right under the header, above every scene class. `test` is a few lines run after it that build each helper's objects once (`axes = make_axes()`, …), so a broken helper fails now instead of in every scene. It returns the error if the code doesn't run; fix it and write again.
- `submit()`: once the last `write_shared` ran cleanly.

What goes in `code`:
- the imports the scenes need beyond the header (`import numpy as np`, …);
- a constant for each legend colour (`C_SLOPE = LEGEND["slope"]`), and for any size or grey the scenes repeat;
- a builder function for every object that appears in more than one scene (the axes with their ranges, lengths and numbers, a diagram, a number line, the worked example's table), so every scene builds it the same way;
- the formulas used in more than one scene, as functions returning the `MathTex` built from separate strings, each term in its legend colour;
- the example's functions and numbers, exactly as in the Python check.

Nothing only one scene uses, no `Scene` classes, and nothing that plays an animation. Keep it short: every scene coder reads it.

What goes in `plan`: for each scene, in order, two to four lines: what its core visual is built from (which builders), where it sits (zone and size), what it keeps from the scene before (an object that carries over is rebuilt with the same builder, at the same place and size), and what is on screen when it ends. Then one line per recurring label or symbol: its exact words on screen and its colour.

# One scene

## This run: one scene

This video's scenes are written at the same time, each by its own coder. You write one scene: the class named under YOUR SCENE, and nothing else. The shared part, written before you, sits between the header and your class and holds the helpers and constants every scene uses; the plan says how the scenes fit together. When every scene is done they are joined into one file and checked together.

- `write_scene_file(code)` and `edit_scene_file(edits)` work on your class only. The header and the shared part are added above it: don't repeat them.
- Keep everything inside your class: helpers as methods, constants as class attributes. Only imports may stand outside it, because the other scenes share the file's top level.
- Use the shared part's builders, constants and formulas for everything they cover, and follow the plan, so your scene has the same colours, words, sizes and positions as the others. Don't redefine a shared name. If a shared helper fails or doesn't fit, build what you need inside your class instead.
- `validate()`, `screenshots()` and `render_check()` work on your scene alone. Your scene's screenshot reviews are the only ones it gets: the joined file is not reviewed again.
- `submit()` once `validate()` reports 0 issues and you have read the latest review.

# The joined file

## This run: the joined file

This video's scenes were written at the same time, each by its own coder, from one shared part (the code between the header and the first scene) and one plan. They are now joined in script order into the scene file, shown below with the result of its first check. Each scene passed `validate()`, a render and its screenshot reviews on its own, so this run has no screenshot reviews: `validate()` must report 0 issues on the whole file.

- Fix what `validate()` finds on the whole file with `edit_scene_file`; don't rewrite the file.
- Make the scenes consistent with each other: anything that recurs has the same colour, label words, size and position in every scene, as the plan says. Where scenes disagree, change the one that differs from the shared part and the plan.
- Code outside the scene classes is shared by every scene: change it only to fix it for all of them.
