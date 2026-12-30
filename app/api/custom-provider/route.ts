/** PR #62's single custom endpoint: discover/manual connect, offline pins,
 * and disconnect. Host boundaries and mutations live behind the server barrel. */
import { customProviderGet, customProviderMutation, serverLocale, serverTranslateFor } from "@/src/server";

export const dynamic = "force-dynamic";
export const GET = customProviderGet;
// inc-16: mutations localize at request time — inject the locale-scoped translate closure (variant A).
const mutation = (request: Request) => customProviderMutation(request, serverTranslateFor(serverLocale()));
export const POST = mutation;
export const PATCH = mutation;
export const DELETE = mutation;
