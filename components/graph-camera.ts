import { DEFAULT_PROJECT_ID } from "@/src/core";

/** Per-device graph camera persistence (zoom+pan view state). v1 in the
 *  key: the stored shape is the renderer's d3 transform {k, x, y}. */
const CAMERA_STORAGE_KEY = "lh.graph.camera.v1";

/** The remembered camera is per project, like the folder filter: each
 *  project's graph keeps its own view. The default project keeps the key
 *  used before projects existed, so its view survives. */
export function cameraStorageKey(projectId: string): string {
	return projectId === DEFAULT_PROJECT_ID ? CAMERA_STORAGE_KEY : `${CAMERA_STORAGE_KEY}.${projectId}`;
}
