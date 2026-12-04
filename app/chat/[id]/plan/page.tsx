import { notFound } from "next/navigation";
import { DetachedPlan } from "@/components/detached-plan";
import { getChat, isTurnRunning } from "@/src/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "The plan" };

export default async function PlanPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!/^[A-Za-z0-9_-]+$/.test(id)) notFound();
	const chat = getChat(id);
	if (!chat) notFound();
	return <DetachedPlan key={id} chatId={id} initialMessages={chat.messages} initiallyInFlight={isTurnRunning(id)} />;
}
