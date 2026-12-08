/** POST asks macOS for the saved language's model; DELETE cancels that download. */
import { appleSttCancelResponse, appleSttInstallResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export function POST() {
	return appleSttInstallResponse();
}

export function DELETE() {
	return appleSttCancelResponse();
}
