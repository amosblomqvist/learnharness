/** Residual learner-visible error surfaces i18n guards (i18n wave, increment 16).
 *  THE guarantees:
 *   1. all eight INC-16 blocks are closed: sourceDeletionErrors (16 leaves incl.
 *      the quote-style pair), sessionDeletionErrors, sourceOrganizationErrors
 *      (incl. the CORE-batch folds), dictationTokenErrors, subscriptionClientErrors,
 *      fileAccessErrors (flat + composites + two CLDR notice groups),
 *      credentialStorageErrors, customProviderErrors — every EN value byte-mirrors
 *      its pre-i18n HEAD literal (the standalone needle verifier checked all source
 *      substrings + occurrence counts against git HEAD before insertion);
 *   2. strict key parity between en.json and ru.json for all eight blocks;
 *   3. RU values are real translations (no EN copies), placeholder sets match,
 *      terminal-punctuation families match leaf-for-leaf;
 *   4. twins: sourceDeletionErrors.extractionRunning == deleteNode.extractionRetryLine
 *      and sourceOrganizationErrors.saveFailedOrg == chainTable.saveFailed in BOTH
 *      locales (DEL-1 item 7 / CP-2 Q-A(i) rulings);
 *   5. glyph/token pins: U+2192 navigation arrows inside guillemets, Deepgram/Member
 *      VERBATIM Latin, «64 КиБ», /models, http(s), 10000, guillemets around {id},
 *      nominative «Доступ к файлам» labels (ruling 47) with the genitive drift NEGATIVE pin;
 *   6. behavioral equivalence: EN interpolation reproduces the pre-i18n composed
 *      strings EXACTLY (composites keep their load-bearing trailing space + EN tail;
 *      the discovery composite keeps its period-inside-leaf shape); RU fills the
 *      locked templates; the notice pairs render per CLDR category (other == many);
 *   7. production-resolution smoke: REAL sites (parseSourceDeletion,
 *      parseOrganizationAction, the keys route 404, the custom-provider 409 etag gate,
 *      the STT token route behind a mocked fetch, the file-access seam composite)
 *      resolve EN under an empty settings record and RU after writeSettings flip;
 *   8. source-wiring pins: deferred literals ABSENT, documented-EN classes PRESENT,
 *      occurrence counts locked, control-flow SHAPES pinned (inc-15 lesson);
 *   9. isolation law honored: LH_DATA_DIR points at a scratch dir BEFORE any import
 *      reaching store/settings → config (machine record carries general.locale=ru).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pluralForm, translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import {
	CUSTOM_PROVIDER, CREDENTIAL_STORAGE, DICTATION_TOKEN, FILE_ACCESS_COMPOSITES, FILE_ACCESS_FLAT,
	FILE_ACCESS_NOTICES_PROTECTED, FILE_ACCESS_NOTICES_UNAVAILABLE, SESSION_DELETION, SOURCE_DELETION,
	SOURCE_ORGANIZATION, SUBSCRIPTION_CLIENT, type Pair,
} from "./residual-error-surfaces-i18n.tables.ts";

// The STT smoke mints behind a mocked fetch; the key must exist in the boot snapshot.
process.env.DEEPGRAM_API_KEY = "guard-test-fake-key";
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-residual-errors-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => { delete process.env.DEEPGRAM_API_KEY; fs.rmSync(DATA, { recursive: true, force: true }); });
// Dynamic AFTER env setup: server/i18n → store/settings → config resolves
// LH_DATA_DIR once at module load (chat-flow.test.ts idiom).
const { serverLocale, serverTranslate, serverTranslateFor } = await import("../src/server/i18n.ts");
const { writeSettings } = await import("../src/store/settings.ts");
type Catalog = Record<string, unknown>;
const BLOCKS = ["sourceDeletionErrors", "sessionDeletionErrors", "sourceOrganizationErrors", "dictationTokenErrors", "subscriptionClientErrors", "fileAccessErrors", "credentialStorageErrors", "customProviderErrors"] as const;
// Top-level key counts (fileAccessErrors holds two nested plural groups → leaf total differs).
const LOCKED_SIZES: Readonly<Record<(typeof BLOCKS)[number], number>> = { sourceDeletionErrors: 20, sessionDeletionErrors: 9, sourceOrganizationErrors: 11, dictationTokenErrors: 7, subscriptionClientErrors: 5, fileAccessErrors: 8, credentialStorageErrors: 3, customProviderErrors: 13 }; // rebase: sourceDeletionErrors 16→20 (four upstream keys), sessionDeletionErrors 5→9 (four new chat-deletion.ts literals).

test("every locked EN/RU value is byte-exact in its catalog", () => {
	const tables: Readonly<Record<string, Pair>> = { ...SOURCE_DELETION, ...SESSION_DELETION, ...SOURCE_ORGANIZATION, ...DICTATION_TOKEN, ...SUBSCRIPTION_CLIENT, ...FILE_ACCESS_FLAT, ...FILE_ACCESS_COMPOSITES, ...CREDENTIAL_STORAGE, ...CUSTOM_PROVIDER };
	for (const [key, pair] of Object.entries(tables)) {
		const block = BLOCKS.find((b) => translateIn(en, `${b}.${key}`) === pair[0]);
		assert.ok(block, `no block contains ${pair[0]} — table/catalog mismatch`);
		assert.equal(translateIn(ru, `${block}.${key}`), pair[1], `ru.json ${block}.${key} drifted`);
	}
	for (const group of [FILE_ACCESS_NOTICES_UNAVAILABLE, FILE_ACCESS_NOTICES_PROTECTED]) {
		for (const [category, pair] of Object.entries(group)) {
			const p = `fileAccessErrors.${group === FILE_ACCESS_NOTICES_UNAVAILABLE ? "noticesUnavailable" : "noticesProtected"}.${category}`;
			assert.equal(translateIn(en, p), pair[0], `en.json ${p} drifted`);
			assert.equal(translateIn(ru, p), pair[1], `ru.json ${p} drifted`);
		}
	}
});

test("all eight blocks exist with strict key parity and locked sizes", () => {
	for (const block of BLOCKS) {
		const enBlock = (en as Catalog)[block], ruBlock = (ru as Catalog)[block];
		assert.ok(enBlock && typeof enBlock === "object", `en.json must have ${block}`);
		assert.ok(ruBlock && typeof ruBlock === "object", `ru.json must have ${block}`);
		assert.deepEqual(Object.keys(ruBlock as object).sort(), Object.keys(enBlock as object).sort(), `${block} key parity`);
		assert.equal(Object.keys(enBlock as object).length, LOCKED_SIZES[block], `${block} EN size drifted`);
		assert.equal(Object.keys(ruBlock as object).length, LOCKED_SIZES[block], `${block} RU size drifted`);
	}
	const leaves = (value: unknown): number => typeof value === "string" ? 1 : Object.values(value as Record<string, unknown>).reduce<number>((n, v) => n + leaves(v), 0);
	assert.equal(leaves((en as Catalog).fileAccessErrors), 14, "fileAccessErrors EN leaf total");
	assert.equal(leaves((ru as Catalog).fileAccessErrors), 14, "fileAccessErrors RU leaf total");
	for (const cat of [en, ru]) {
		const group = ((cat as Catalog).fileAccessErrors as Catalog).noticesUnavailable as object;
		assert.deepEqual(Object.keys(group).sort(), ["few", "many", "one", "other"], "plural group forms");
	}
});
test("no leaf copies EN, placeholder sets match, terminal punctuation families match", () => {
	const leaves = (value: unknown, prefix: string): [string, string][] => {
		if (typeof value !== "object" || value === null) return [[prefix, String(value)]];
		return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => leaves(v, `${prefix}.${k}`));
	};
	for (const block of BLOCKS) {
		const eL = leaves((en as Catalog)[block], ""), rL = leaves((ru as Catalog)[block], "");
		assert.equal(eL.length, rL.length, `${block} leaf-count parity`);
		const eMap = new Map(eL.map(([p, v]) => [p, v] as const));
		const rMap = new Map(rL.map(([p, v]) => [p, v] as const));
		assert.deepEqual([...rMap.keys()], [...eMap.keys()], `${block} leaf order/name parity`);
		for (const [pathKey, enValue] of eMap) {
			const ruValue = rMap.get(pathKey)!;
			assert.notEqual(ruValue, enValue, `${pathKey} RU copies EN`);
			const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(",");
			assert.equal(ph(ruValue), ph(enValue), `${pathKey} placeholder sets differ`);
			assert.equal(ruValue.endsWith("."), enValue.endsWith("."), `${pathKey} terminal punctuation differs`);
		}
	}
});

test("twins equal their anchors in BOTH locales", () => {
	for (const cat of [en, ru]) {
		const c = cat as Catalog;
		assert.equal(translateIn(cat, "sourceDeletionErrors.extractionRunning"), translateIn(cat, "deleteNode.extractionRetryLine"), "extractionRunning twin drifted");
		assert.equal(translateIn(cat, "sourceOrganizationErrors.saveFailedOrg"), translateIn(cat, "chainTable.saveFailed"), "saveFailedOrg twin drifted");
	}
	// Anchor EN bytes derived from the locked tables (the needle verifier pinned them against HEAD sources).
	assert.equal(translateIn(en, "deleteNode.extractionRetryLine"), SOURCE_DELETION.extractionRunning[0]);
	assert.equal(translateIn(en, "chainTable.saveFailed"), "Could not save source organization.");
});

test("glyph and token pins: arrows in guillemets, verbatim Latin tokens, nominative labels", () => {
	// Navigation paths carry U+2192 inside guillemets on the RU side (DICT-SUB + FA rulings).
	assert.ok(DICTATION_TOKEN.deepgramAuthRejected[1].includes("\u2192"), "deepgramAuthRejected lost the arrow");
	assert.ok(DICTATION_TOKEN.deepgramAuthRejected[1].includes("\u00ab") && DICTATION_TOKEN.deepgramAuthRejected[1].includes("\u00bb"), "deepgramAuthRejected lost its guillemets");
	for (const pair of Object.values(FILE_ACCESS_FLAT)) {
		assert.ok(pair[1].includes("\u2192"), `file-access RU lost the arrow: ${pair[0]}`);
		assert.ok(pair[1].includes("\u00ab"), `file-access RU lost guillemets: ${pair[0]}`);
	}
	// Deepgram / Member stay VERBATIM Latin inside RU sentences.
	assert.ok(DICTATION_TOKEN.deepgramMintForbidden[1].includes("Deepgram"), "Deepgram must stay Latin");
	assert.ok(DICTATION_TOKEN.deepgramMintForbidden[1].includes("Member"), "Member must stay Latin");
	assert.ok(DICTATION_TOKEN.deepgramMintForbidden[1].includes("(403 Forbidden)"), "the 403 tuple stays verbatim");
	// CP-2 anchors honored.
	assert.ok(CUSTOM_PROVIDER.bodyExceedsLimit[1].includes("64 \u041a\u0438\u0411"), "bodyExceedsLimit lost «64 КиБ»");
	assert.ok(CUSTOM_PROVIDER.noModelsFound[1].includes("/models"), "noModelsFound lost /models");
	assert.ok(CUSTOM_PROVIDER.discoveryFailure[1].includes("/models"), "discoveryFailure lost /models");
	assert.ok(CUSTOM_PROVIDER.baseUrlInvalid[1].includes("http(s)"), "baseUrlInvalid lost http(s)");
	assert.ok(CUSTOM_PROVIDER.modelListTooLarge[1].includes("10000"), "modelListTooLarge lost 10000");
	// unknownKey keeps {id} verbatim inside RU guillemets (KEYS ruling).
	assert.ok(CREDENTIAL_STORAGE.unknownKey[1].includes("\u00ab{id}\u00bb"), "unknownKey lost guillemets around {id}");
	// Ruling 47: NOMINATIVE quoted labels win — positive pin plus the genitive drift NEGATIVE pin.
	for (const pair of Object.values(FILE_ACCESS_NOTICES_UNAVAILABLE)) {
		assert.ok(pair[1].includes("\u00ab\u0414\u043e\u0441\u0442\u0443\u043f \u043a \u0444\u0430\u0439\u043b\u0430\u043c\u00bb"), "notice label must be nominative «Доступ к файлам»");
		assert.ok(!pair[1].includes("\u0414\u043e\u0441\u0442\u0443\u043f\u0430"), "notice label drifted to genitive «Доступа»");
	}
});
test("behavioral: EN interpolation reproduces the pre-i18n composed strings exactly", () => {
	// Composites keep their load-bearing trailing space; the EN tail stays VERBATIM (Q2/Q3 ruling).
	const TAIL_OUTSIDE = "Use ls without a path to list allowed folders, or ask the learner to adjust File access in Settings \u2192 Agent \u2192 Tools.";
	const TAIL_PROTECTED = "Do not paste credentials or private transcripts into chat. Use another source or a manually reviewed, non-sensitive excerpt.";
	assert.ok(FILE_ACCESS_COMPOSITES.outsideAllowedPrefix[0].endsWith(". "), "outsideAllowedPrefix lost its load-bearing trailing space");
	assert.ok(FILE_ACCESS_COMPOSITES.protectedLocationPrefix[0].endsWith(". "), "protectedLocationPrefix lost its load-bearing trailing space");
	assert.equal(
		serverTranslate("en", "fileAccessErrors.outsideAllowedPrefix", { absolute: "P" }) + TAIL_OUTSIDE,
		"Access denied: P is outside the allowed folders, or no allowed folders are available. " + TAIL_OUTSIDE,
	);
	assert.equal(
		serverTranslate("en", "fileAccessErrors.protectedLocationPrefix", { absolute: "P" }) + TAIL_PROTECTED,
		"Access denied: P is a protected location. Learner file tools cannot open it. " + TAIL_PROTECTED,
	);
	// Interpolated single leaves reproduce their HEAD compositions byte-for-byte.
	assert.equal(serverTranslate("en", "dictationTokenErrors.tokenGrantFailed", { status: 500, detail: "boom" }), "Deepgram token grant failed (500): boom");
	assert.equal(serverTranslate("en", "customProviderErrors.discoveryFailure", { detail: "Endpoint down" }), "Endpoint down. If this endpoint has no /models list, add model IDs manually.");
	assert.equal(serverTranslate("en", "credentialStorageErrors.unknownKey", { id: "X" }), 'unknown key "X"');
	// blockedIn quote composition: glyphs live INSIDE the leaves; EN keeps curly quotes byte-identical.
	assert.equal(SOURCE_DELETION.titleQuoted[0], "\u201c{title}\u201d");
	assert.equal(SOURCE_DELETION.untitledQuoted[0], "\u201cUntitled\u201d");
	assert.equal(
		serverTranslate("en", "sourceDeletionErrors.turnInFlightNamed", { name: serverTranslate("en", "sourceDeletionErrors.titleQuoted", { title: "My Chat" }) }),
		SOURCE_DELETION.turnInFlightNamed[0].replace("{name}", "\u201cMy Chat\u201d"),
	);
});

test("behavioral: RU fills the locked templates", () => {
	assert.equal(serverTranslate("ru", "dictationTokenErrors.unreachableWithDetail", { detail: "ECONNREFUSED" }), DICTATION_TOKEN.unreachableWithDetail[1].replaceAll("{detail}", "ECONNREFUSED"));
	assert.equal(serverTranslate("ru", "credentialStorageErrors.unknownKey", { id: "FOO" }), CREDENTIAL_STORAGE.unknownKey[1].replaceAll("{id}", "FOO"));
	assert.equal(serverTranslate("ru", "customProviderErrors.discoveryFailure", { detail: "down" }), CUSTOM_PROVIDER.discoveryFailure[1].replaceAll("{detail}", "down"));
	assert.equal(serverTranslate("ru", "subscriptionClientErrors.signInTabClosed"), SUBSCRIPTION_CLIENT.signInTabClosed[1]);
	assert.equal(serverTranslate("ru", "fileAccessErrors.fileAccessBlocked"), FILE_ACCESS_FLAT.fileAccessBlocked[1]);
	assert.equal(serverTranslate("ru", "customProviderErrors.staleChanged"), CUSTOM_PROVIDER.staleChanged[1]);
	assert.equal(serverTranslate("ru", "sessionDeletionErrors.noSuchSession"), SESSION_DELETION.noSuchSession[1]);
});

test("behavioral: the notice pairs follow CLDR categories and other == many verbatim", () => {
	for (const [group, blockKey, ph] of [[FILE_ACCESS_NOTICES_UNAVAILABLE, "noticesUnavailable", "{count}"], [FILE_ACCESS_NOTICES_PROTECTED, "noticesProtected", "{protectedRoots}"]] as const) {
		for (const [count, category] of [[1, "one"], [2, "few"], [5, "many"], [11, "many"]] as const) {
			const rendered = serverTranslate("ru", `fileAccessErrors.${blockKey}.${pluralForm("ru", count)}`, { [ph.slice(1, -1)]: count });
			assert.equal(rendered, group[category][1].replaceAll(ph, String(count)), `count=${count} must render the ${category} form`);
		}
		assert.equal(serverTranslate("ru", `fileAccessErrors.${blockKey}.other`, { [ph.slice(1, -1)]: 3 }), group.other[1].replaceAll(ph, "3"), "other must equal many verbatim");
		assert.equal(serverTranslate("en", `fileAccessErrors.${blockKey}.one`, { [ph.slice(1, -1)]: 1 }), group.one[0].replaceAll(ph, "1"), "EN mirrors the single source literal");
	}
});
test("production smoke A: deletion, organization and keys sites follow the settings-record locale", async () => {
	const { parseSourceDeletion, SourceDeletionError } = await import("../src/server/source-deletion.ts");
	const { parseOrganizationAction } = await import("../src/core/source-organization.ts");
	const { PUT: putKey } = await import("../app/api/keys/[id]/route.ts");

	// Isolated storage defaults to the factory locale.
	assert.equal(serverLocale(), "en", "an empty settings record must resolve the factory default");
	const tEn = serverTranslateFor(serverLocale());
	assert.throws(() => parseSourceDeletion(null, tEn), (error: unknown) => {
		assert.ok(error instanceof SourceDeletionError);
		assert.equal((error as Error).message, SOURCE_DELETION.invalidRequest[0]);
		return true;
	});
	assert.throws(() => parseOrganizationAction({ action: "rename-source", id: "x", name: "" }, tEn), (error: unknown) => {
		assert.equal((error as Error).message, SOURCE_ORGANIZATION.emptyName[0]);
		return true;
	});
	const res = await putKey(new Request("http://localhost/api/keys/GUARD_UNKNOWN"), { params: Promise.resolve({ id: "GUARD_UNKNOWN" }) });
	assert.equal(res.status, 404);
	assert.deepEqual(await res.json(), { error: CREDENTIAL_STORAGE.unknownKey[0].replace("{id}", "GUARD_UNKNOWN") });

	// Flip the learner's language through THE settings record itself…
	writeSettings({ general: { locale: "ru" } });
	assert.equal(serverLocale(), "ru", "the stored locale must drive serverLocale()");
	const tRu = serverTranslateFor(serverLocale());
	assert.throws(() => parseSourceDeletion(null, tRu), (error: unknown) => {
		assert.equal((error as Error).message, SOURCE_DELETION.invalidRequest[1]);
		return true;
	});
	assert.throws(() => parseOrganizationAction({ action: "rename-source", id: "x", name: "" }, tRu), (error: unknown) => {
		assert.equal((error as Error).message, SOURCE_ORGANIZATION.emptyName[1]);
		return true;
	});
	const ruRes = await putKey(new Request("http://localhost/api/keys/GUARD_UNKNOWN"), { params: Promise.resolve({ id: "GUARD_UNKNOWN" }) });
	assert.equal(ruRes.status, 404);
	assert.deepEqual(await ruRes.json(), { error: CREDENTIAL_STORAGE.unknownKey[1].replaceAll("{id}", "GUARD_UNKNOWN") });

	// Restore for hygiene (later tests in other files re-isolate anyway).
	writeSettings({ general: { locale: "en" } });
});
test("production smoke B: custom-provider etag gate, STT token mint and the file-access seam follow the locale", async (t) => {
	const { customProviderMutation } = await import("../src/server/custom-provider-http.ts");
	const { GET: getSttToken } = await import("../app/api/stt/token/route.ts");
	const { guardSourcePath, setFileAccessI18n } = await import("../src/agent/tools/file-access.ts");
	const { DEFAULT_APP_LOCALE, translateEn } = await import("../src/core/i18n.ts");

	// The mutation route injects its own closure; call the handler directly with the
	// record-derived closure (the exact production shape from app/api/custom-provider/route.ts).
	const mutationReq = () => new Request("http://localhost/api/custom-provider", {
		method: "DELETE", headers: { origin: "http://localhost", "content-type": "application/json", "if-match": "bogus-etag" },
	});
	let res = await customProviderMutation(mutationReq(), serverTranslateFor(serverLocale()));
	assert.equal(res.status, 409); // stale etag gate fires BEFORE any write
	assert.deepEqual(await res.json(), { error: CUSTOM_PROVIDER.staleChanged[0] });

	// STT mint behind a mocked upstream 403 (Member-role failure class).
	t.mock.method(globalThis, "fetch", async () => Response.json({ error: "forbidden" }, { status: 403 }));
	res = await getSttToken();
	assert.equal(res.status, 502);
	assert.deepEqual(await res.json(), { message: DICTATION_TOKEN.deepgramMintForbidden[0] });

	// File-access seam: the default factory EN reproduces the HEAD composition byte-for-byte
	// (localized prefix leaf + VERBATIM EN tail, load-bearing trailing space included).
	const TAIL_OUTSIDE = "Use ls without a path to list allowed folders, or ask the learner to adjust File access in Settings \u2192 Agent \u2192 Tools.";
	const allowed = path.join(DATA, "allowed"); fs.mkdirSync(allowed);
	const outside = path.join(DATA, "outside.txt");
	const policy = { restricted: true, folders: [allowed], unavailable: [] };
	assert.throws(() => guardSourcePath(outside, policy), (error: unknown) => {
		assert.equal((error as Error).message, FILE_ACCESS_COMPOSITES.outsideAllowedPrefix[0].replace("{absolute}", outside) + TAIL_OUTSIDE);
		return true;
	});

	// Wire the seam dynamically (chat-handler shape), flip the record locale…
	setFileAccessI18n(() => ({ locale: serverLocale(), translate: serverTranslateFor(serverLocale()) }));
	writeSettings({ general: { locale: "ru" } });
	assert.equal(serverLocale(), "ru");

	// …and every site resolves RU from the SAME call shapes.
	res = await customProviderMutation(mutationReq(), serverTranslateFor(serverLocale()));
	assert.equal(res.status, 409);
	assert.deepEqual(await res.json(), { error: CUSTOM_PROVIDER.staleChanged[1] });
	res = await getSttToken();
	assert.equal(res.status, 502);
	assert.deepEqual(await res.json(), { message: DICTATION_TOKEN.deepgramMintForbidden[1] });
	// RU prefix + EN tail — the Q2/Q3 composite ruling made observable.
	assert.throws(() => guardSourcePath(outside, policy), (error: unknown) => {
		assert.equal((error as Error).message, FILE_ACCESS_COMPOSITES.outsideAllowedPrefix[1].replace("{absolute}", outside) + TAIL_OUTSIDE);
		return true;
	});

	// Restore for hygiene.
	writeSettings({ general: { locale: "en" } });
	setFileAccessI18n(() => ({ locale: DEFAULT_APP_LOCALE, translate: translateEn }));
});
test("source wiring A: deferred literals are ABSENT (table-derived), occurrence counts locked", () => {
	const src = (file: string) => fs.readFileSync(file, "utf8");
	const countOf = (text: string, re: RegExp) => (text.match(re) ?? []).length;
	// Dead-literal pins derive their bytes from the locked tables — zero hand transcription.
	const expectAbsent = (file: string, text: string, pairs: readonly Pair[]) => {
		for (const pair of pairs) assert.ok(!text.includes(pair[0]), `${file} still hardcodes ${pair[0]}`);
	};
	expectAbsent("src/server/chats.ts", src("src/server/chats.ts"), [SESSION_DELETION.noSuchSession, SESSION_DELETION.turnInFlight, SESSION_DELETION.jobsRunning, SESSION_DELETION.extractionWindingDown, SESSION_DELETION.recordRemovalFailed]);
	// Rebase: #1745 moved the session-deletion flow from chats.ts into
	// chat-deletion.ts — the wired literals live there now.
	expectAbsent("src/server/chat-deletion.ts", src("src/server/chat-deletion.ts"), [SESSION_DELETION.noSuchSession, SESSION_DELETION.turnInFlight, SESSION_DELETION.jobsRunning, SESSION_DELETION.extractionWindingDown, SESSION_DELETION.recordRemovalFailed]);
	expectAbsent("src/server/source-deletion.ts", src("src/server/source-deletion.ts"), [SOURCE_DELETION.invalidRequest, SOURCE_DELETION.idsMustBeArrays, SOURCE_DELETION.deletionExplicit, SOURCE_DELETION.selectAtLeastOne, SOURCE_DELETION.scopeRequired, SOURCE_DELETION.folderNotFound, SOURCE_DELETION.folderScopeChanged, SOURCE_DELETION.folderDeleteFallback, SOURCE_DELETION.sourceDeleteFallback]);
	const coreOrg = src("src/core/source-organization.ts");
	expectAbsent("src/core/source-organization.ts", coreOrg, [SOURCE_ORGANIZATION.corruptRecord, SOURCE_ORGANIZATION.emptyName, SOURCE_ORGANIZATION.parentFolderGone, SOURCE_ORGANIZATION.sourceNotFound, SOURCE_ORGANIZATION.folderGone, SOURCE_ORGANIZATION.moveIntoSelfDenied, SOURCE_ORGANIZATION.onlyEmptyFolders]);
	const serverOrg = src("src/server/source-organization.ts");
	expectAbsent("src/server/source-organization.ts", serverOrg, [SOURCE_ORGANIZATION.requestTooLarge, SOURCE_ORGANIZATION.missingAction, SOURCE_ORGANIZATION.unreadableAction]);
	expectAbsent("src/store/settings.ts", src("src/store/settings.ts"), [FILE_ACCESS_FLAT.fileAccessBlocked]);
	const stt = src("app/api/stt/token/route.ts");
	expectAbsent("app/api/stt/token/route.ts", stt, [DICTATION_TOKEN.deepgramMintForbidden, DICTATION_TOKEN.deepgramAuthRejected, DICTATION_TOKEN.grantNoToken, DICTATION_TOKEN.unreachableBare]);
	const subClient = src("components/settings/subscription-client.ts");
	expectAbsent("components/settings/subscription-client.ts", subClient, Object.values(SUBSCRIPTION_CLIENT));
	const keysRoute = src("app/api/keys/[id]/route.ts");
	expectAbsent("app/api/keys/[id]/route.ts", keysRoute, [CREDENTIAL_STORAGE.storageUnavailable]);
	expectAbsent("app/api/settings/[section]/route.ts", src("app/api/settings/[section]/route.ts"), [CREDENTIAL_STORAGE.credentialClearFailed]);
	const cpHttp = src("src/server/custom-provider-http.ts");
	expectAbsent("src/server/custom-provider-http.ts", cpHttp, [CUSTOM_PROVIDER.staleChanged, CUSTOM_PROVIDER.saveFailed, CUSTOM_PROVIDER.authStorageUnavailable, CUSTOM_PROVIDER.baseUrlInvalid, CUSTOM_PROVIDER.chooseKeylessToClear, CUSTOM_PROVIDER.envOwnsKey, CUSTOM_PROVIDER.reuseConsent, CUSTOM_PROVIDER.apiKeyModeRequiresKey, CUSTOM_PROVIDER.noModelsFound, CUSTOM_PROVIDER.noEndpointConfigured, CUSTOM_PROVIDER.modelListTooLarge, CUSTOM_PROVIDER.bodyExceedsLimit]);
	const agentFa = src("src/agent/tools/file-access.ts");
	assert.ok(!agentFa.includes("preferences cannot be read"), "file-access still hardcodes configErrorUnreadable");
	assert.ok(!agentFa.includes("invalid policy. Repair File access"), "file-access still hardcodes configErrorInvalidPolicy");
	const fsShared = src("src/agent/tools/fs-shared.ts");
	assert.ok(!fsShared.includes("Skipped ${policy.unavailable.length}"), "fs-shared still hardcodes the unavailable notice");
	assert.ok(!fsShared.includes("Skipped ${protectedRoots}"), "fs-shared still hardcodes the protected notice");
	assert.ok(!fsShared.includes('"Access denied: no accessible allowed folders'), "fs-shared still hardcodes noAccessibleFolders");

	// Occurrence counts locked at the wiring-time values (verified by lh-inc16-counts.mjs).
	// Rebase: the sessionDeletionErrors wiring moved from chats.ts (8 sites)
	// to chat-deletion.ts (9 sites — the five moved keys plus the four new
	// #1745 literals; deletionIoFailure reuses sourceDeletionErrors).
	assert.equal(countOf(src("src/server/chat-deletion.ts"), /translate\("sessionDeletionErrors\./g), 9);
	assert.equal(countOf(src("src/server/source-deletion.ts"), /translate\("sourceDeletionErrors\./g), 17);
	assert.equal(countOf(coreOrg, /translate\("sourceOrganizationErrors\./g), 7);
	assert.equal(countOf(serverOrg, /translate\("sourceOrganizationErrors\./g), 5);
	assert.equal(countOf(stt, /\bt\("|translate\("/g), 6);
	assert.equal(countOf(subClient, /clientTranslate\("subscriptionClientErrors\./g), 5);
	assert.equal(countOf(keysRoute, /\bt\("/g), 4);
	assert.equal(countOf(agentFa, /getFileAccessI18n\(\)\.translate\(/g), 3);
	assert.equal(countOf(fsShared, /translate\(/g), 4);
	assert.equal(countOf(cpHttp, /translate\("customProviderErrors\./g), 15);
	assert.equal(countOf(cpHttp, /stale\(translate\)/g), 2);
	assert.equal(countOf(cpHttp, /, translate\)/g), 3);
});
test("source wiring B: documented-EN classes stay PRESENT, control-flow shapes pinned, no orphans", () => {
	const src = (file: string) => fs.readFileSync(file, "utf8");
	const countOf = (text: string, re: RegExp) => (text.match(re) ?? []).length;

	// Documented EN-only classes (inc-12 P1 / CP-1 rulings) keep their literals verbatim.
	assert.ok(src("src/server/file-access.ts").includes('"Invalid file-access folder for this server filesystem"'), "expandFolder demotion literal drifted (CP-1c)");
	const keysRoute = src("app/api/keys/[id]/route.ts");
	assert.ok(keysRoute.includes('"body must be JSON"'), "keys body-shape guard drifted (P1)");
	assert.ok(keysRoute.includes('"body must be {value: string}"'), "keys body-shape guard drifted (P1)");
	assert.ok(src("app/api/stt/token/route.ts").includes("No DEEPGRAM_API_KEY"), "the dev-setup message drifted (P1)");
	const cpHttp = src("src/server/custom-provider-http.ts");
	for (const keep of ["trusted same-origin request", "JSON content-type is required", "Unsupported method", "Choose Keyless or API key authentication", "API key must be a string", '"Invalid JSON body"', '"Invalid JSON body."']) {
		assert.ok(cpHttp.includes(keep), `custom-provider protocol guard drifted (P1): ${keep}`);
	}
	const coreOrg = src("src/core/source-organization.ts");
	for (const keep of ['"Invalid source organization action."', '"A source or folder ID is required."', '"Invalid parent folder."', '"Invalid move kind."', '"Unknown source organization action."']) {
		assert.ok(coreOrg.includes(keep), `core shape-guard literal drifted (P1): ${keep}`);
	}
	const fsShared = src("src/agent/tools/fs-shared.ts");
	assert.ok(fsShared.includes("[truncated]"), "the pi truncateGrepLine marker drifted (P2/P3)");
	assert.ok(fsShared.includes("export function formatSize"), "the pi formatSize idiom drifted (P2/P3)");

	// Seam + composition-root wiring present.
	assert.ok(agentSeamExports(), "file-access lost its i18n seam exports");
	function agentSeamExports() { const t = src("src/agent/tools/file-access.ts"); return t.includes("export function setFileAccessI18n") && t.includes("export function getFileAccessI18n"); }
	const handler = src("src/server/chat-handler.ts");
	assert.ok(handler.includes("setFileAccessPolicy(() => fileAccessPolicy(serverTranslateFor(serverLocale())))"), "chat-handler policy seam lost its dynamic closure");
	assert.ok(handler.includes("setFileAccessI18n(() =>"), "chat-handler lost the i18n seam wiring");
	assert.ok(src("app/api/custom-provider/route.ts").includes("customProviderMutation(request, serverTranslateFor(serverLocale()))"), "the custom-provider route lost its injection wrapper");
	assert.ok(src("app/api/settings/route.ts").includes("fileAccessConfigurationError(serverTranslateFor(serverLocale()))"), "GET /api/settings lost its locale injection");
	assert.ok(countOf(src("app/api/settings/[section]/route.ts"), /\bt\("/g) === 1, "[section] route credentialClearFailed reference count");
	assert.ok(src("components/dictation-engines.ts").includes('clientTranslate("dictationTokenErrors.tokenRouteStatus"'), "the client token-route fallback lost its translation");

	// Control-flow SHAPES (inc-15 lesson: tsc cannot catch dropped conditions/throws).
	// Pin the RUNTIME guards — rebase: the getChat guards moved with the
	// #1745 extraction into chat-deletion.ts (the notFound helper is the
	// single shape; both former chats.ts sites route through it).
	assert.equal(countOf(src("src/server/chat-deletion.ts"), /new ChatDeletionError\(translate\("sessionDeletionErrors\.noSuchSession"\), 404, "not_found", id\)/g), 1, "the not_found outcome shape drifted");
	assert.equal(countOf(src("src/server/chat-deletion.ts"), /throw new Error\(translate\("sessionDeletionErrors\.recordRemovalFailed"\)\)/g), 1, "deleteReservedChatRecord lost its throw shape");
	assert.equal(countOf(src("src/store/settings.ts"), /ok: false, error: translate\("fileAccessErrors\.fileAccessBlocked"\)/g), 5, "settings store lost an ok-flag branch");
	assert.equal(countOf(cpHttp, /error instanceof CustomBodyLimitError \? translate\("customProviderErrors\.bodyExceedsLimit"\)/g), 1, "the body-limit catch arm drifted");
	assert.equal(countOf(cpHttp, /error instanceof SyntaxError \? "Invalid JSON body\."/g), 1, "the SyntaxError catch arm drifted");
	const sd = src("src/server/source-deletion.ts");
	assert.equal(countOf(sd, /turnInFlightNamed/g), 1, "blockedIn lost the turn_in_flight arm");
	assert.equal(countOf(sd, /jobsRunningNamed/g), 1, "blockedIn lost the jobs_running arm");
	assert.equal(countOf(sd, /extractionWindingDownNamed/g), 1, "blockedIn lost the extraction_winding_down arm");
	assert.equal(countOf(sd, /titleQuoted/g), 1, "blockedIn lost the quote-style leaf");
	assert.equal(countOf(sd, /untitledQuoted/g), 1, "blockedIn lost the untitled quote leaf");

	// Orphan scan: no bare translate expression statements anywhere in the wired server files.
	for (const f of ["src/server/chats.ts", "src/server/chat-deletion.ts", "src/server/source-deletion.ts", "src/server/source-organization.ts", "src/server/custom-provider-http.ts", "src/store/settings.ts", "src/core/source-organization.ts"]) {
		for (const line of src(f).split("\n")) {
			const trimmed = line.trim();
			if (/^(translate|serverTranslate)\(.*\);?$/.test(trimmed)) assert.fail(`orphan expression-statement line in ${f}: ${trimmed}`);
		}
	}
});