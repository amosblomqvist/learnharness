import { SyllabusWorkspace } from "@/components/syllabus/syllabus-workspace";
import { getSyllabusView, listSyllabi } from "@/src/server";

export const dynamic = "force-dynamic";

export default function SyllabusPage() {
	const syllabi = listSyllabi();
	const active = syllabi[0] ? getSyllabusView(syllabi[0].id) : null;
	return <SyllabusWorkspace initialSyllabi={syllabi} initialActive={active} />;
}
