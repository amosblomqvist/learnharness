import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml") as { load(source: string): unknown };
const workflowSource = readFileSync(new URL("../.github/workflows/discord-progress.yml", import.meta.url), "utf8");
const workflow = yaml.load(workflowSource) as {
	on: Record<string, unknown>;
	permissions: Record<string, unknown>;
	jobs: { notify: {
		if: string; "runs-on": string; "timeout-minutes": number;
		steps: Array<{ name: string; shell: string; env: Record<string, string>; run: string }>;
	} };
};
const step = workflow.jobs.notify.steps[0];
assert.ok(step);
assert.ok(step.run.startsWith("python3 -I - <<'PY'\n"));
assert.ok(step.run.endsWith("\nPY\n"));
const python = step.run.slice("python3 -I - <<'PY'\n".length, -"PY\n".length);

// Executes the EXACT inline sender. No checkout/import of a separate sender is
// needed by Actions. Every socket is denied, and HTTP is replaced before main.
const harness = String.raw`
import contextlib
import io
import json
import os
import socket
import sys
import tempfile
import urllib.error
import urllib.request

inputs = json.load(sys.stdin)
def denied(*args, **kwargs):
    raise AssertionError("Offline fixture attempted network access")
socket.socket = denied
socket.create_connection = denied
namespace = {"__name__": "offline_fixture"}
exec(compile(inputs["python"], "discord-progress-inline.py", "exec"), namespace)
calls = []
handlers_seen = []
class Response:
    status = inputs.get("status", 204)
    def __enter__(self): return self
    def __exit__(self, *args): pass
class Opener:
    def open(self, request, timeout):
        calls.append({"method": request.method, "payload": json.loads(request.data), "timeout": timeout})
        assert request.full_url == "https://discord.com/api/webhooks/0/OFFLINE_NOT_A_CREDENTIAL"
        assert request.get_header("Content-type") == "application/json"
        if inputs.get("failure") == "http":
            raise urllib.error.HTTPError(request.full_url, inputs.get("status", 500), "SECRET body " + request.full_url, {}, io.BytesIO(b"SECRET body"))
        if inputs.get("failure") == "timeout":
            raise TimeoutError("SECRET " + request.full_url)
        if inputs.get("failure") == "url":
            raise urllib.error.URLError("SECRET " + request.full_url)
        return Response()
def build_opener(*handlers):
    handlers_seen.extend(type(handler).__name__ for handler in handlers)
    assert handlers[0].proxies == {}
    redirect = handlers[1]
    for code in [301, 302, 303, 307, 308]:
        assert redirect.redirect_request(None, None, code, "redirect", {}, "https://example.invalid/") is None
    return Opener()
namespace["urllib"].request.build_opener = build_opener
output = io.StringIO()
with tempfile.TemporaryDirectory() as scratch:
    os.environ.clear()
    os.environ.update({"HOME": scratch, "TMPDIR": scratch, "GITHUB_REPOSITORY": inputs.get("repository", "amosblomqvist/learnharness"), "GITHUB_EVENT_NAME": inputs.get("name", "pull_request_target"), "GITHUB_EVENT_PATH": os.path.join(scratch, "event.json")})
    if not inputs.get("missing_secret"):
        os.environ["DISCORD_GITHUB_WEBHOOK_URL"] = inputs.get("webhook", "https://discord.com/api/webhooks/0/OFFLINE_NOT_A_CREDENTIAL")
    with open(os.environ["GITHUB_EVENT_PATH"], "w", encoding="utf-8") as event_file:
        event_file.write("not JSON" if inputs.get("malformed") else json.dumps(inputs["event"]))
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
        result = namespace["main"]()
print(json.dumps({"result": result, "calls": calls, "output": output.getvalue(), "handlers": handlers_seen}))
`;

type Fixture = Record<string, unknown>;
type Result = {
	result: number; output: string; handlers: string[];
	calls: Array<{ method: string; timeout: number; payload: {
		allowed_mentions: { parse: string[] };
		embeds: Array<{ title: string; url: string; description: string }>;
	} }>;
};
function run(event: Fixture, options: Fixture = {}): Result {
	const scratch = mkdtempSync(join(tmpdir(), "lh-discord-offline-"));
	try {
		const child = spawnSync("python3", ["-I", "-c", harness], {
			input: JSON.stringify({ python, event, ...options }), encoding: "utf8",
			env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, NODE_ENV: "test" }, timeout: 10_000,
		});
		assert.ifError(child.error);
		assert.equal(child.status, 0, child.stderr);
		assert.equal(child.stderr, "");
		return JSON.parse(child.stdout) as Result;
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
function delivered(result: Result) {
	assert.equal(result.calls.length, 1);
	const call = result.calls[0];
	assert.ok(call);
	return call;
}
function official(): Fixture {
	return { full_name: "amosblomqvist/learnharness", name: "learnharness", owner: { login: "amosblomqvist" }, private: false, fork: false, visibility: "public" };
}
function pr(overrides: Fixture = {}): Fixture {
	return {
		action: "closed", number: 42, repository: official(),
		pull_request: {
			number: 42, title: "A useful improvement", state: "closed", draft: false, merged: true,
			base: { ref: "main", repo: official() }, head: { repo: { private: false, fork: true } },
			user: { login: "contributor" }, merged_by: { login: "merger" },
			body: "DO NOT POST THIS BODY", html_url: "https://example.invalid/untrusted", ...overrides,
		},
	};
}
function release(overrides: Fixture = {}): Fixture {
	return {
		action: "published", repository: official(), release: {
			draft: false, prerelease: false, tag_name: "v1.2.3", published_at: "2026-11-12T02:21:57Z",
			body: "DO NOT POST THESE NOTES", html_url: "https://example.invalid/untrusted", ...overrides,
		},
	};
}
function ignored(event: Fixture, options: Fixture = {}) {
	const result = run(event, options);
	assert.equal(result.result, 0, result.output);
	assert.deepEqual(result.calls, []);
}

describe("Discord progress workflow isolation", () => {
	it("uses only the two approved triggers, zero token permissions and one inline step", () => {
		assert.deepEqual(workflow.on, {
			pull_request_target: { types: ["closed"], branches: ["main"] },
			release: { types: ["published"] },
		});
		assert.deepEqual(workflow.permissions, {});
		assert.deepEqual(Object.keys(workflow.jobs), ["notify"]);
		assert.equal(workflow.jobs.notify["runs-on"], "ubuntu-24.04");
		assert.equal(workflow.jobs.notify["timeout-minutes"], 2);
		assert.match(workflow.jobs.notify.if, /github\.repository == 'amosblomqvist\/learnharness'/);
		assert.match(workflow.jobs.notify.if, /github\.event\.pull_request\.merged == true/);
		assert.equal(workflow.jobs.notify.steps.length, 1);
		assert.deepEqual(Object.keys(step).sort(), ["env", "name", "run", "shell"]);
		assert.equal(step.shell, "bash");
		assert.deepEqual(step.env, { DISCORD_GITHUB_WEBHOOK_URL: "${{ secrets.DISCORD_GITHUB_WEBHOOK_URL }}" });
		assert.doesNotMatch(step.run, /\$\{\{|GITHUB_TOKEN|subprocess|os\.system|eval\(/);
		const syntax = spawnSync("bash", ["-n"], {
			input: step.run, encoding: "utf8",
			env: { PATH: process.env.PATH, NODE_ENV: "test" },
		});
		assert.ifError(syntax.error);
		assert.equal(syntax.status, 0, syntax.stderr);
	});
	it("notifies once for a merged main PR, credits its fork author, not the merger", () => {
		const result = run(pr());
		assert.equal(result.result, 0);
		assert.equal(result.calls.length, 1);
		assert.equal(delivered(result).method, "POST");
		assert.equal(delivered(result).timeout, 10);
		assert.deepEqual(delivered(result).payload, {
			embeds: [{ title: "Merged #42: A useful improvement", url: "https://github.com/amosblomqvist/learnharness/pull/42", description: "Author: `contributor` · Merged into `main`, not a release." }],
			allowed_mentions: { parse: [] },
		});
		assert.deepEqual(result.handlers, ["ProxyHandler", "NoRedirect"]);
	});
	it("allows bot authors and deleted public-fork head repositories", () => {
		assert.equal(run(pr({ user: { login: "dependabot[bot]" }, head: { repo: null } })).calls.length, 1);
	});
	for (const [label, overrides] of Object.entries({
		unmerged: { merged: false }, "nonboolean merged": { merged: "true" },
		open: { state: "open" }, draft: { draft: true }, "other branch": { base: { ref: "dev", repo: official() } },
		"wrong base repo": { base: { ref: "main", repo: { ...official(), full_name: "other/repo" } } },
		"private fork": { head: { repo: { private: true } } },
		"invalid number": { number: "42" }, "mismatched number": { number: 43 },
		"missing author": { user: null }, "hostile author": { user: { login: "@everyone\n$(evil)" } },
		"missing title": { title: null },
	})) it(`ignores ${label} PRs`, () => ignored(pr(overrides)));
	for (const name of ["pull_request", "push", "issues", "workflow_dispatch", "workflow_run"]) {
		it(`ignores ${name} events even with merged PR metadata`, () => ignored(pr(), { name }));
	}
	for (const action of ["opened", "edited", "synchronize"]) {
		it(`ignores PR action ${action}`, () => ignored({ ...pr(), action }));
	}
	for (const [label, overrides] of Object.entries({
		other: { full_name: "other/learnharness" }, private: { private: true },
		fork: { fork: true }, "missing visibility": { visibility: null },
		"private visibility": { visibility: "private" }, "wrong owner": { owner: { login: "other" } },
		"nonboolean visibility": { private: "false" },
	})) it(`ignores ${label} repositories for both events`, () => {
		for (const [event, name] of [[pr(), "pull_request_target"], [release(), "release"]] as const) {
			ignored({ ...event, repository: { ...official(), ...overrides } }, { name });
		}
	});
	it("also rejects a copied workflow's runtime repository and malformed JSON safely", () => {
		ignored(pr(), { repository: "other/repo" });
		const result = run(pr(), { malformed: true });
		assert.equal(result.result, 1);
		assert.deepEqual(result.calls, []);
		assert.equal(result.output, "::error::Could not read public progress event.\n");
	});
});

describe("public release notifications and untrusted data", () => {
	for (const prerelease of [false, true]) it(`labels ${prerelease ? "prereleases" : "stable releases"} and provides fixed links`, () => {
		const result = run(release({ prerelease }), { name: "release" });
		assert.equal(result.result, 0);
		assert.equal(result.calls.length, 1);
		assert.deepEqual(delivered(result).payload, {
			embeds: [{ title: `${prerelease ? "Prerelease" : "Released"}: LearnHarness v1.2.3`, url: "https://github.com/amosblomqvist/learnharness/releases/tag/v1.2.3", description: "[Downloads](https://learnharness.ai/download/)" }],
			allowed_mentions: { parse: [] },
		});
	});
	for (const [label, overrides] of Object.entries({
		draft: { draft: true }, unpublished: { published_at: null }, "empty publication": { published_at: "" },
		"missing prerelease flag": { prerelease: null }, "missing tag": { tag_name: null },
		"oversize link": { tag_name: "a".repeat(2100) }, "control tag": { tag_name: "v1\n" },
		"dot path": { tag_name: "." }, "parent path": { tag_name: ".." },
	})) it(`ignores ${label} releases`, () => ignored(release(overrides), { name: "release" }));
	for (const action of ["created", "edited", "unpublished", "released", "prereleased"]) {
		it(`ignores release action ${action}`, () => ignored({ ...release(), action }, { name: "release" }));
	}
	it("encodes a tag as one URL path value, never trusts event URLs", () => {
		const tag = "v/雪?x=#@everyone";
		const result = run(release({ tag_name: tag }), { name: "release" });
		assert.equal(delivered(result).payload.embeds[0]!.url, `https://github.com/amosblomqvist/learnharness/releases/tag/${encodeURIComponent(tag)}`);
	});
	it("keeps mention/shell/Markdown-like titles inert JSON, never including bodies", () => {
		const title = '@everyone <@123> <@&456> $(touch /tmp/NEVER) `id` ${x} " \\ [fake](https://example.invalid/)';
		const result = run(pr({ title }));
		assert.equal(delivered(result).payload.embeds[0]!.title, `Merged #42: ${title}`);
		assert.deepEqual(delivered(result).payload.allowed_mentions, { parse: [] });
		assert.doesNotMatch(JSON.stringify(result.calls), /DO NOT POST|merger/);
	});
	it("bounds UTF-16 length, removes controls/surrogates and preserves whole code points", () => {
		for (const title of ["🦉雪".repeat(3000), "x\n\r\u202ey\u0000z\ud800" + "a".repeat(500)]) {
			for (const [event, name] of [[pr({ title }), "pull_request_target"], [release({ tag_name: "🦉".repeat(150) }), "release"]] as const) {
				const result = run(event, { name });
				const embed = delivered(result).payload.embeds[0];
				assert.ok(embed);
				assert.ok(embed.title.length <= 256);
				assert.ok(embed.title.endsWith("…"));
				assert.equal(embed.title.isWellFormed(), true);
				assert.doesNotMatch(embed.title, /[\r\n\u202e\u0000]/);
				assert.ok(embed.title.length + embed.description.length <= 6000);
			}
		}
	});
});

describe("credential-free mocked delivery failures", () => {
	it("fails safely when a secret is absent; ignored events do not require it", () => {
		const result = run(pr(), { missing_secret: true });
		assert.equal(result.result, 1);
		assert.deepEqual(result.calls, []);
		assert.equal(result.output, "::error::Missing DISCORD_GITHUB_WEBHOOK_URL.\n");
		ignored(pr({ merged: false }), { missing_secret: true });
	});
	for (const webhook of ["not-a-url", "https://discord.com/api/webhooks/0/OFFLINE/github", "https://example.invalid/api/webhooks/0/OFFLINE", "http://discord.com/api/webhooks/0/OFFLINE", "https://discord.com/api/webhooks/0/OFFLINE?x=1"]) {
		it(`rejects non-native configuration case ${webhook.split(":")[0]} without transport`, () => {
			const result = run(pr(), { webhook });
			assert.equal(result.result, 1);
			assert.deepEqual(result.calls, []);
			assert.equal(result.output, "::error::Invalid native Discord webhook configuration.\n");
		});
	}
	for (const status of [301, 302, 307, 308, 400, 401, 403, 404, 429, 500, 503]) {
		it(`sanitizes HTTP ${status}, does not retry or leak URL/body`, () => {
			const result = run(pr(), { failure: "http", status });
			assert.equal(result.result, 1);
			assert.equal(result.calls.length, 1);
			assert.equal(result.output, `::error::Discord notification failed (HTTP ${status}); not retried.\n`);
			assert.doesNotMatch(result.output, /https:|OFFLINE|SECRET/);
		});
	}
	for (const failure of ["timeout", "url"]) it(`does not retry ambiguous ${failure} failures`, () => {
		const result = run(pr(), { failure });
		assert.equal(result.result, 1);
		assert.equal(result.calls.length, 1);
		assert.equal(result.output, "::error::Discord notification transport failed; delivery uncertain, not retried.\n");
	});
	it("rejects unexpected non-success responses even when the transport returns normally", () => {
		const result = run(pr(), { status: 500 });
		assert.equal(result.result, 1);
		assert.equal(result.calls.length, 1);
	});
	it("truthfully allows duplicates on rerun rather than claiming durable deduplication", () => {
		for (let i = 0; i < 2; i++) {
			const result = run(pr());
			assert.equal(result.calls.length, 1);
			assert.match(result.output, /Reruns can duplicate/);
		}
	});
});
