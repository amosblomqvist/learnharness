# Plan 5: Plugin Host UI — Implementation Plan

**Goal:** Keep the plugin system in full and redo the host UI it draws into in the new style (design §10, "host UI re-implemented in the new style"; §8.4, "Plugin `graph` buttons go in this screen's title bar").

**Scope.** Presentation only. The plugin API, manager, sandboxing and placements are untouched.

1. **Sidebar:** placed actions render as nav rows under a "Plugins" label, which shows only when something is placed. This replaces the uppercase two-column grid.
2. **Title bars:** top-bar placements and the overflow trigger are quiet 28px controls (mute text, `bg-jlt-hover` on hover). Plugin view titles use Inter 14px like lesson titles.
3. **Graph:** `graph` placements are icon buttons in the graph title bar, next to Find. The floating left rail and its CSS are removed.
4. **Surfaces:** plugin menus, dialogs, overlays and cards drop shadows, backdrop blur and the 12–16px radii, using 6px for windows and popovers and 4px for cards. Dialog backdrops are `bg-black/50`. Translucent surfaces are `bg-background/90`. Card labels are sentence case.
5. **Tests:** the style pins in plugin-chrome, plugin-background-ui, plugin-session-surfaces, plugin-ui and plugin-view-shell are updated to these contracts.

Done in commits `3cf95005` and the sidebar commit that follows.
