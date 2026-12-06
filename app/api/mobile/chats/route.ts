import { createMobileSession, listMobileSessions } from "@/src/server";
export const dynamic = "force-dynamic";
export const GET = listMobileSessions;
export const POST = createMobileSession;
