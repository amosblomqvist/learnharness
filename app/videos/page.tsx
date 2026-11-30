import { redirect } from "next/navigation";

export default function VideosIndex() {
	redirect("/videos/new");
}
