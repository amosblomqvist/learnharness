"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { NewProjectDialog, ProjectSettingsDialog } from "@/components/project-dialogs";
import { useProject, type ProjectSummary } from "@/components/project-context";
import { NEW_PROJECT_PATH, pathAfterSwitch } from "@/components/project-navigation";
import { cn } from "@/lib/utils";

/*
 * The sidebar's project switcher: the current project's name on a quiet row
 * under the header band; its dropdown lists the projects (the current one
 * marked), then New project and Project settings. Same menu contract as the
 * session context menu: MenuShell places it, any pointerdown outside it or
 * its anchor closes it.
 */

const ITEM = "flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent";

/** The menu's pure body: what the dropdown shows for a registry. */
export function ProjectMenuBody({ projects, current, onSelect, onNew, onSettings }: {
	projects: readonly ProjectSummary[];
	current: string;
	onSelect: (id: string) => void;
	onNew: () => void;
	onSettings: () => void;
}) {
	return (
		<>
			<div role="group" aria-label="Projects" className="flex flex-col gap-0.5">
				{projects.map((p) => (
					<button key={p.id} type="button" role="menuitemradio" aria-checked={p.id === current} data-testid={`project-option-${p.id}`}
						data-current={p.id === current ? "true" : undefined} onClick={() => onSelect(p.id)} className={ITEM}>
						<CheckIcon aria-hidden="true" className={cn("size-3 shrink-0", p.id === current ? "opacity-100" : "opacity-0")} />
						<span className="min-w-0 flex-1 truncate">{p.name}</span>
					</button>
				))}
			</div>
			<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
			<button type="button" data-testid="project-new" onClick={onNew} className={ITEM}>
				<PlusIcon aria-hidden="true" className="size-3 shrink-0" />New project
			</button>
			<button type="button" data-testid="project-settings" onClick={onSettings} className={ITEM}>
				<SettingsIcon aria-hidden="true" className="size-3 shrink-0" />Project settings
			</button>
		</>
	);
}

export function ProjectSwitcher() {
	const { projects, current, currentProject, switchProject } = useProject();
	const interactions = useInteractionLayers();
	const pathname = usePathname();
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [creating, setCreating] = useState(false);
	const [editing, setEditing] = useState(false);
	const anchorRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="project-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (anchorRef.current?.contains(target)) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions]);

	const select = (id: string) => {
		setOpen(false);
		if (id === current) return;
		// A session of the old project does not belong to the new one: go to
		// the new project's home while the switch saves.
		const home = pathAfterSwitch(pathname);
		const switched = switchProject(id);
		if (home) router.push(home);
		void switched;
	};

	return (
		<div className="lh-no-drag px-3 pb-1">
			<button ref={anchorRef} type="button" data-testid="project-switcher" aria-haspopup="menu" aria-expanded={open} title="Switch project"
				onClick={() => setOpen((o) => !o)}
				className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
				<span className="sr-only">Project:</span>
				<span data-testid="project-current-name" className="min-w-0 flex-1 truncate text-left">{currentProject.name}</span>
				<ChevronsUpDownIcon aria-hidden="true" className="size-3 shrink-0" />
			</button>
			{open && (
				<MenuShell onClose={() => { setOpen(false); return "closed"; }} anchorRef={anchorRef} testid="project-menu" preferredSide="down" align="left"
					menuClass="flex w-64 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl">
					<ProjectMenuBody projects={projects} current={current} onSelect={select}
						onNew={() => { setOpen(false); setCreating(true); }}
						onSettings={() => { setOpen(false); setEditing(true); }} />
				</MenuShell>
			)}
			<NewProjectDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => {
				// The new project becomes current and opens on its own home.
				void switchProject(id);
				router.push(NEW_PROJECT_PATH);
			}} />
			<ProjectSettingsDialog open={editing} projectId={current} onClose={() => setEditing(false)} />
		</div>
	);
}
