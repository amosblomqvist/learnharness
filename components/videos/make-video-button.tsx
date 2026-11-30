"use client";

import { useRouter } from "next/navigation";
import { ClapperboardIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { seedVideo } from "./video-seed";

/** In a lesson's title bar: make a video from this lesson. */
export function MakeVideoButton({ chatId, title }: { chatId: string; title: string }) {
	const router = useRouter();
	return (
		<Hint label="Make a video">
			<button type="button" aria-label="Make a video" data-testid="lesson-make-video"
				onClick={() => { seedVideo({ sources: [{ kind: "lesson", label: title || "This lesson", chatId }], from: `the lesson "${title}"` }); router.push("/videos/new"); }}
				className="flex size-7 items-center justify-center rounded-sm text-jlt-mute transition-colors hover:bg-jlt-hover hover:text-foreground">
				<ClapperboardIcon aria-hidden="true" className="size-4" />
			</button>
		</Hint>
	);
}
