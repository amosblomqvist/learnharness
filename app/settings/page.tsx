import { redirect } from "next/navigation";

// Settings is a dialog, not a page; the route only redirects.
export default function SettingsPage() {
	redirect("/chat/new");
}
