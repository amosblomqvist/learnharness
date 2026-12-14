"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ActivitiesCatalog } from "@/components/activities-catalog";
import { useGeneralSettings } from "@/components/settings/general-settings";

export const dynamic = "force-dynamic";

export default function ActivitiesPage() {
	const router = useRouter();
	const { activities } = useGeneralSettings();

	useEffect(() => {
		if (activities === false) {
			router.replace("/");
		}
	}, [activities, router]);

	if (activities === false) return null;

	return <ActivitiesCatalog />;
}
