import { ChatKeepAlive } from "@/components/chat-keep-alive";

/** Session switches keep recent sessions mounted (components/chat-keep-alive.tsx). */
export default function ChatLayout({ children }: { children: React.ReactNode }) {
	return <ChatKeepAlive>{children}</ChatKeepAlive>;
}
