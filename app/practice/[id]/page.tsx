import { PracticeScreen } from "@/components/practice/practice-screen";
import { getPractice, practiceCost } from "@/src/server";

// Read per request: the set changes while it generates and grades.
export const dynamic = "force-dynamic";

export default async function PracticePage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const set = getPractice(id);
	return <PracticeScreen id={id} initial={set ? { set, cost: practiceCost(set) } : null} />;
}
