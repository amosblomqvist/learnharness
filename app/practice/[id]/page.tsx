import { PracticeScreen } from "@/components/practice/practice-screen";

export default async function PracticePage({ params }: { params: Promise<{ id: string }> }) {
	return <PracticeScreen id={(await params).id} />;
}
