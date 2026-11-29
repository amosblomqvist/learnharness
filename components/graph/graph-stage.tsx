"use client";

import { useEffect, useRef, type MutableRefObject } from "react";
import { GraphRenderer } from "./graph-renderer";
import type { GraphModel } from "./graph-model";

export type GraphStageApi = {
	flyToGroup: (path: string[]) => void;
	flyToClaim: (id: string) => void;
	fit: () => void;
};

/** The canvas + label layer. The renderer owns everything imperative;
 *  this component only forwards props and callbacks. */
export function GraphStage({
	model,
	selected = null,
	spotlight = null,
	preview = false,
	onSelect,
	onGroupClick,
	onLevelChange,
	apiRef,
	className,
}: {
	model: GraphModel;
	selected?: string | null;
	spotlight?: Set<string> | null;
	preview?: boolean;
	onSelect?: (id: string | null) => void;
	onGroupClick?: (path: string[]) => void;
	onLevelChange?: (level: number) => void;
	apiRef?: MutableRefObject<GraphStageApi | null>;
	className?: string;
}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const rendererRef = useRef<GraphRenderer | null>(null);
	const callbacks = useRef({ onSelect, onGroupClick, onLevelChange });
	callbacks.current = { onSelect, onGroupClick, onLevelChange };

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const renderer = new GraphRenderer(host, {
			preview,
			onSelect: (id) => callbacks.current.onSelect?.(id),
			onGroupClick: (path) => callbacks.current.onGroupClick?.(path),
			onLevelChange: (level) => callbacks.current.onLevelChange?.(level),
		});
		rendererRef.current = renderer;
		if (apiRef) apiRef.current = {
			flyToGroup: (path) => renderer.flyToGroup(path),
			flyToClaim: (id) => renderer.flyToClaim(id),
			fit: () => renderer.fit(true),
		};
		return () => {
			renderer.destroy();
			rendererRef.current = null;
			if (apiRef) apiRef.current = null;
		};
	}, [preview, apiRef]);

	useEffect(() => { rendererRef.current?.setModel(model); }, [model, preview]);
	useEffect(() => { rendererRef.current?.setSelected(selected); }, [selected, model, preview]);
	useEffect(() => { rendererRef.current?.setSpotlight(spotlight); }, [spotlight, model, preview]);

	return <div ref={hostRef} data-testid="graph-stage" className={className ?? "absolute inset-0"} />;
}
