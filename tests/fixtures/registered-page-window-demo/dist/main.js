export function activate(ctx) {
	if (typeof ctx.registerPageWindow !== "function") {
		throw new Error("This demo requires a LearnHarness build with registered page windows.");
	}

	let mountNumber = 0;
	function text(parent, tag, content) {
		const element = parent.ownerDocument.createElement(tag);
		element.textContent = content;
		parent.append(element);
		return element;
	}

	function button(parent, signal, label, onClick, disabled = false) {
		const slot = parent.ownerDocument.createElement("div");
		parent.append(slot);
		return ctx.ui.mountButton(slot, { label, onClick, disabled, variant: "outline", size: "sm" }, { signal });
	}

	function draft(container, title) {
		const body = container.ownerDocument.createElement("div");
		body.style.cssText = "display:grid;gap:0.5rem;max-width:36rem;padding:1.75rem 1rem";
		container.append(body);
		text(body, "h2", title);
		const label = text(body, "label", `Draft · mount #${++mountNumber}`);
		const input = label.ownerDocument.createElement("textarea");
		input.setAttribute("aria-label", `${title} draft`);
		input.setAttribute("data-plugin-initial-focus", "");
		input.rows = 3;
		input.placeholder = "Type something here";
		input.style.cssText = "display:block;width:100%;padding:0.5rem;border:1px solid var(--border);border-radius:0.35rem;background:var(--background);color:var(--foreground)";
		label.append(input);
		return body;
	}

	const floatSpec = {
		id: "scratchpad",
		title: "Registered float",
		dockable: true, // Omit presentation to exercise the floating default.
		mount(container) {
			const body = draft(container, "Registered float");
			return () => body.remove();
		},
	};
	let float = ctx.registerPageWindow(floatSpec);
	const cover = ctx.registerPageWindow({
		id: "cover",
		title: "Registered cover",
		presentation: "surface",
		dockable: true,
		mount(container) {
			const body = draft(container, "Registered cover");
			return () => body.remove();
		},
	});
	const panel = ctx.registerSidePanel({
		id: "scratchpad", // Deliberately the same local ID as the registered float.
		title: "Registered panel",
		mount(container, { signal, surfaceTarget }) {
			const body = draft(container, "Registered panel");
			button(body, signal, "Open registered cover here", () => { cover.open(surfaceTarget); });
			return () => body.remove();
		},
	});

	function openAdHoc(presentation, signal) {
		const title = presentation === "floating" ? "Ad hoc float" : "Ad hoc cover";
		const props = {
			title,
			content(container) {
				const body = draft(container, title);
				return () => body.remove();
			},
		};
		const options = { signal, dockable: true };
		if (presentation === "floating") ctx.ui.openFloatingWindow(props, options);
		else ctx.ui.openSurface(props, options);
	}

	for (const [viewId, name] of [["a", "Window demo A"], ["b", "Window demo B"]]) {
		ctx.registerView({
			id: viewId, name,
			mount(container, signal) {
				const page = container.ownerDocument.createElement("div");
				page.style.cssText = "display:grid;gap:0.75rem;padding:1rem";
				container.append(page);
				text(page, "p", "Edit a draft, then Pin or Unpin it. Use the sidebar to switch demo pages.");
				const controls = page.ownerDocument.createElement("div");
				controls.style.cssText = "display:flex;flex-wrap:wrap;gap:0.5rem";
				page.append(controls);
				let opening;
				const forget = () => {
					opening?.dispose();
					opening = undefined;
					forgetOne.update({ disabled: true });
				};
				button(controls, signal, "Open registered float", () => {
					opening = float.open();
					forgetOne.update({ disabled: false });
				});
				button(controls, signal, "Open registered cover", () => { cover.open(); });
				button(controls, signal, "Open registered panel", () => { panel.open(); });
				button(controls, signal, "Open ad hoc float", () => openAdHoc("floating", signal));
				button(controls, signal, "Open ad hoc cover", () => openAdHoc("surface", signal));
				const forgetOne = button(controls, signal, "Forget this page’s float", forget, true);
				button(controls, signal, "Forget float on all pages", () => {
					float.dispose();
					// Re-register the same factory so missing windows show deletion, not just absence of the factory.
					float = ctx.registerPageWindow(floatSpec);
					opening = undefined;
					forgetOne.update({ disabled: true });
				});
				return () => page.remove();
			},
		});
		ctx.registerAction({ id: `open-${viewId}`, name, run: () => ctx.app.openView(viewId) });
		ctx.placeAction({ id: `sidebar-${viewId}`, actionId: `open-${viewId}`, location: "sidebar" });
	}
}
