import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import time

import pytest

from cli_anything.learnharness.core.profile import open_profile


WORKSPACE = Path(__file__).resolve().parents[4] / "workspace"
FIXTURE = WORKSPACE / "tests/fixtures/golden-data"
FIXTURE_ID = "chat_mv293wv5_10656952"


def _resolve_cli(name):
    binary = shutil.which(name)
    if binary:
        print(f"[_resolve_cli] Using installed command: {binary}")
        return [binary]
    if os.environ.get("CLI_ANYTHING_FORCE_INSTALLED") == "1":
        raise RuntimeError(f"Install {name} in the test environment.")
    module = name.removeprefix("cli-anything-")
    return [sys.executable, "-m", f"cli_anything.{module}"]


FAKE_NEXT = """
const fs = require("fs");
const http = require("http");
fs.writeFileSync("next.pid", String(process.pid));
const server = http.createServer((request, response) => {
  response.writeHead(200, {"Content-Type": "application/json"});
  response.end(JSON.stringify({chats: []}));
});
server.listen(0, "127.0.0.1", () => {
  console.log(`- Local: http://127.0.0.1:${server.address().port}`);
  console.log("Ready in 1ms");
});
"""


def process_exists(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def run_cli(*args, **kwargs):
    return subprocess.run(
        _resolve_cli("cli-anything-learnharness") + list(args),
        capture_output=True, text=True, timeout=180, **kwargs,
    )


class TestCLISubprocess:
    def test_installed_help(self):
        result = run_cli("--help")
        assert result.returncode == 0, result.stderr
        assert "--profile" in result.stdout and "session" in result.stdout and "graph" in result.stdout

    def test_json_repl_help_is_json(self):
        result = run_cli("--json", input="help\nsession --help\ngraph show --help\nexit\n")
        assert result.returncode == 0 and not result.stderr, result.stderr
        overview, session_help, graph_help = map(json.loads, result.stdout.splitlines())
        assert set(overview["commands"]) == {"session", "graph", "exit"}
        assert overview["commands"]["session"] == "List, read, create, rename, and export sessions."
        assert "rename" in session_help["help"] and "export" in session_help["help"]
        assert "graph snapshot" in graph_help["help"]


    def test_installed_session_and_graph_round_trip(self, tmp_path):
        profile = open_profile(tmp_path / "isolated", WORKSPACE)
        (profile / "data/chats").mkdir(parents=True)
        shutil.copyfile(FIXTURE / "chats" / f"{FIXTURE_ID}.json", profile / "data/chats" / f"{FIXTURE_ID}.json")
        shutil.copytree(FIXTURE / "graph", profile / "data/graph")
        args = ("--workspace", str(WORKSPACE), "--profile", str(profile), "--json")
        output = tmp_path / "fixture transcript.md"
        batch = "\n".join([
            "session list",
            "session create 'CLI round trip' --kind practice",
            f"session rename {FIXTURE_ID} 'Renamed fixture'",
            f"session show {FIXTURE_ID}",
            f"session export {FIXTURE_ID} {shlex.quote(str(output))}",
            "graph show",
            "exit",
        ])
        first = run_cli(*args, input=batch)
        assert first.returncode == 0 and not first.stderr, first.stderr
        listing, created, renamed, shown, exported, graph = map(json.loads, first.stdout.splitlines())
        assert any(item["id"] == FIXTURE_ID for item in listing["chats"])
        assert created["id"] != FIXTURE_ID and created["title"] == "CLI round trip"
        assert renamed["title"] == shown["title"] == "Renamed fixture"
        assert shown["messages"]
        assert exported["path"] == str(output) and exported["bytes"] == output.stat().st_size
        markdown = output.read_text(encoding="utf-8")
        assert markdown.startswith("# Renamed fixture")
        assert "test session. ask a few questions" in markdown
        assert graph["propositions"] and graph["chains"]
        print(f"Verified Markdown: {output}")
        second = run_cli(*args, input=f"session show {created['id']}\nsession show missing\nexit\n")
        assert second.returncode == 0, second.stderr
        persisted = json.loads(second.stdout)
        assert persisted["id"] == created["id"]
        assert persisted["title"] == "CLI round trip" and persisted["kind"] == "practice"
        assert "HTTP 404" in json.loads(second.stderr)["error"]


@pytest.mark.skipif(os.name == "nt" or not shutil.which("node"), reason="Needs POSIX signals and Node.js.")
def test_sigterm_stops_local_server(tmp_path):
    workspace = tmp_path / "checkout/workspace"
    next_bin = workspace / "node_modules/next/dist/bin/next"
    next_bin.parent.mkdir(parents=True)
    next_bin.write_text(FAKE_NEXT, encoding="utf-8")
    cli = subprocess.Popen(
        _resolve_cli("cli-anything-learnharness")
        + ["--workspace", str(workspace), "--profile", str(tmp_path / "profile"), "--json"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    server_pid = None
    try:
        cli.stdin.write("session list\n")
        cli.stdin.flush()
        assert json.loads(cli.stdout.readline()) == {"chats": []}
        server_pid = int((workspace / "next.pid").read_text())
        cli.send_signal(signal.SIGTERM)
        assert cli.wait(timeout=30) == 128 + signal.SIGTERM
        deadline = time.monotonic() + 10
        while process_exists(server_pid) and time.monotonic() < deadline:
            time.sleep(0.1)
        assert not process_exists(server_pid)
    finally:
        cli.kill()
        cli.wait()
        if server_pid and process_exists(server_pid):
            os.kill(server_pid, signal.SIGKILL)
