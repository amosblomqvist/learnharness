import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
	DEFAULT_UI_LANGUAGE,
	FACTORY_SETTINGS,
	MESSAGE_CATALOGS,
	UI_LANGUAGES,
	formatAgentLanguageDirective,
	isUiLanguage,
	resolveSettings,
	sanitizeUserSettings,
	translate,
	type MessageKey,
} from "../src/core/index.ts";
import { parseGeneralSettingsBody } from "../src/server/settings-body.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import { composeSideChatInstructions } from "../src/agent/side-chat.ts";
import { I18nProvider } from "../components/i18n.tsx";
import { LanguageSettings } from "../components/settings/language-settings.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { KnowledgeSummary } from "../components/minimal-home.tsx";
import { AbortTurnBody } from "../components/abort-turn-dialog.tsx";
import { PhaseChip } from "../components/phase-divider.tsx";

describe("core i18n", () => {
	it("ships complete, non-empty catalogs with exact key parity against English", () => {
		const enKeys = Object.keys(MESSAGE_CATALOGS.en).sort();
		assert.ok(enKeys.length > 0);
		for (const lang of UI_LANGUAGES) {
			const catalog = MESSAGE_CATALOGS[lang.code];
			const keys = Object.keys(catalog).sort();
			assert.deepEqual(keys, enKeys, `locale "${lang.code}" key set must match English`);
			for (const key of enKeys) {
				const value = catalog[key as MessageKey];
				assert.equal(typeof value, "string");
				assert.ok(value.trim().length > 0, `locale "${lang.code}" key "${key}" must not be empty`);
			}
		}
	});

	it("keeps every translation's {placeholders} identical to the English message", () => {
		const placeholders = (message: string) => [...message.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
		for (const lang of UI_LANGUAGES) {
			for (const [key, english] of Object.entries(MESSAGE_CATALOGS.en)) {
				const translated = MESSAGE_CATALOGS[lang.code][key as MessageKey];
				assert.deepEqual(placeholders(translated), placeholders(english), `locale "${lang.code}" key "${key}" placeholders`);
			}
		}
	});

	it("validates supported language codes", () => {
		assert.equal(DEFAULT_UI_LANGUAGE, "en");
		assert.equal(isUiLanguage("en"), true);
		assert.equal(isUiLanguage("ko"), true);
		assert.equal(isUiLanguage("fr"), false);
		assert.equal(isUiLanguage(""), false);
		assert.equal(isUiLanguage(null), false);
		assert.equal(isUiLanguage(42), false);
	});

	it("translates keys and interpolates parameters", () => {
		assert.equal(translate("en", "settings.title"), "Settings");
		assert.equal(translate("ko", "settings.title"), "설정");
		assert.equal(translate("en", "settings.general.version", { version: "0.8.0" }), "Version 0.8.0");
		assert.equal(translate("ko", "settings.general.version", { version: "0.8.0" }), "버전 0.8.0");
		assert.equal(translate("ko", "home.summaryPropositionsMany", { count: 3 }), "명제 3개");
	});

	it("returns null agent directive for English and Korean directive for ko", () => {
		assert.equal(formatAgentLanguageDirective("en"), null);
		const koDirective = formatAgentLanguageDirective("ko");
		assert.ok(koDirective);
		assert.match(koDirective, /Korean/);
		assert.match(koDirective, /한국어/);
	});
});

describe("general settings language persistence and validation", () => {
	it("defaults general.language to en and general.matchAgentLanguage to true", () => {
		assert.equal(FACTORY_SETTINGS.general.language, "en");
		assert.equal(FACTORY_SETTINGS.general.matchAgentLanguage, true);
		const resolved = resolveSettings(null);
		assert.equal(resolved.general.language, "en");
		assert.equal(resolved.general.matchAgentLanguage, true);
	});

	it("sanitizes valid language settings and drops invalid disk values", () => {
		const valid = sanitizeUserSettings({
			version: 1,
			general: { autoUpdate: false, language: "ko", matchAgentLanguage: false },
		});
		assert.ok(valid);
		assert.deepEqual(valid.general, { autoUpdate: false, language: "ko", matchAgentLanguage: false });

		const invalid = sanitizeUserSettings({
			version: 1,
			general: { language: "zz", matchAgentLanguage: "yes" },
		});
		assert.ok(invalid);
		assert.deepEqual(invalid.general, {});
		const resolved = resolveSettings(invalid);
		assert.equal(resolved.general.language, "en");
		assert.equal(resolved.general.matchAgentLanguage, true);
	});

	it("strictly validates PUT /api/settings/general payloads", () => {
		const ok = parseGeneralSettingsBody({ language: "ko", matchAgentLanguage: false });
		assert.equal(ok.ok, true);
		if (ok.ok) {
			assert.deepEqual(ok.settings, { language: "ko", matchAgentLanguage: false });
		}

		const badLang = parseGeneralSettingsBody({ language: "xx" });
		assert.equal(badLang.ok, false);
		if (!badLang.ok) assert.match(badLang.error, /language must be one of/);

		const badMatch = parseGeneralSettingsBody({ matchAgentLanguage: "true" });
		assert.equal(badMatch.ok, false);
		if (!badMatch.ok) assert.match(badMatch.error, /matchAgentLanguage must be a boolean/);
	});
});

describe("agent prompt language directive composition", () => {
	it("keeps English prompts byte-identical and appends directive for Korean", () => {
		const baseTeacher = composeInstructions("teacher");
		assert.equal(composeInstructions("teacher", undefined, "en"), baseTeacher);

		const koTeacher = composeInstructions("teacher", undefined, "ko");
		assert.ok(koTeacher.startsWith(baseTeacher));
		assert.match(koTeacher, /## Response Language/);
		assert.match(koTeacher, /Korean \(한국어\)/);

		const baseSide = composeSideChatInstructions({});
		assert.equal(composeSideChatInstructions({}, "en"), baseSide);
		const koSide = composeSideChatInstructions({}, "ko");
		assert.ok(koSide.startsWith(baseSide));
		assert.match(koSide, /Korean \(한국어\)/);
	});
});

describe("UI SSR localization", () => {
	it("renders LanguageSettings in English and Korean", () => {
		const enHtml = renderToStaticMarkup(
			<I18nProvider initialLanguage="en">
				<LanguageSettings
					language="en"
					matchAgentLanguage={true}
					onLanguageChange={() => {}}
					onMatchAgentLanguageChange={() => {}}
				/>
			</I18nProvider>,
		);
		assert.match(enHtml, /Language/);
		assert.match(enHtml, /Match AI response language/);
		assert.match(enHtml, /English/);

		const koHtml = renderToStaticMarkup(
			<I18nProvider initialLanguage="ko">
				<LanguageSettings
					language="ko"
					matchAgentLanguage={true}
					onLanguageChange={() => {}}
					onMatchAgentLanguageChange={() => {}}
				/>
			</I18nProvider>,
		);
		assert.match(koHtml, /언어/);
		assert.match(koHtml, /AI 응답 언어를 UI 언어에 맞춤/);
		assert.match(koHtml, /한국어/);
	});

	it("renders SettingsDialogBody, KnowledgeSummary, AbortTurnBody, and PhaseChip in Korean", () => {
		const dialogKo = renderToStaticMarkup(
			<I18nProvider initialLanguage="ko">
				<SettingsDialogBody onClose={() => {}} initialSection="general" />
			</I18nProvider>,
		);
		assert.match(dialogKo, /설정/);
		assert.match(dialogKo, /일반/);
		assert.match(dialogKo, /프로바이더/);

		const summaryKo = renderToStaticMarkup(
			<I18nProvider initialLanguage="ko">
				<KnowledgeSummary propositions={2} chains={1} teachSessions={3} practiceSessions={1} importedNotes={0} />
			</I18nProvider>,
		);
		assert.match(summaryKo, /명제 2개/);
		assert.match(summaryKo, /체인 1개/);
		assert.match(summaryKo, /학습 세션 3개/);

		const abortKo = renderToStaticMarkup(
			<I18nProvider initialLanguage="ko">
				<AbortTurnBody mode="turn" onClose={() => {}} onConfirm={() => {}} />
			</I18nProvider>,
		);
		assert.match(abortKo, /이 턴을 중단할까요\?/);
		assert.match(abortKo, /취소/);

		const phaseKo = renderToStaticMarkup(
			<I18nProvider initialLanguage="ko">
				<PhaseChip phase="teach" />
			</I18nProvider>,
		);
		assert.match(phaseKo, /학습/);
	});
});
