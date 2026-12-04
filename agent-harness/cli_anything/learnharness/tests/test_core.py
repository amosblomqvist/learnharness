import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from cli_anything.learnharness.core.profile import MARKER, open_profile
from cli_anything.learnharness.core.sessions import save_markdown, session_route
from cli_anything.learnharness.utils.learnharness_backend import Backend, BackendError, server_environment


@pytest.fixture
def workspace(tmp_path):
    root = tmp_path / "checkout" / "workspace"
    root.mkdir(parents=True)
    return root


def test_profile_persists_only_with_marker(tmp_path, workspace):
    profile = tmp_path / "profile"
    assert open_profile(profile, workspace) == profile
    assert (profile / MARKER).is_file()
    assert open_profile(profile, workspace) == profile
    (profile / MARKER).unlink()
    with pytest.raises(ValueError, match="new directory"):
        open_profile(profile, workspace)


def test_checkout_profile_is_refused(workspace):
    with pytest.raises(ValueError, match="outside"):
        open_profile(workspace / "data", workspace)
    assert not (workspace / "data").exists()


def test_linked_data_is_refused(tmp_path, workspace):
    profile = open_profile(tmp_path / "profile", workspace)
    try:
        (profile / "data").symlink_to(workspace / "data", target_is_directory=True)
    except OSError:
        pytest.skip("This host does not permit creating a test symlink.")
    with pytest.raises(ValueError, match="linked"):
        open_profile(profile, workspace)


def test_environment_ignores_live_configuration(tmp_path, monkeypatch):
    monkeypatch.setenv("LH_DATA_DIR", "/real/data")
    monkeypatch.setenv("LH_AUTH_FILE", "/real/auth.json")
    monkeypatch.setenv("OPENAI_API_KEY", "unusable-test-value")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:1")
    env = server_environment(tmp_path / "profile", tmp_path / "runtime", "test-secret")
    assert env["LH_DATA_DIR"] == str(tmp_path / "profile/data")
    assert env["LH_AUTH_FILE"] == str(tmp_path / "runtime/auth.json")
    assert env["LH_DESKTOP_API_SECRET"] == "test-secret"
    assert "OPENAI_API_KEY" not in env
    assert "HTTPS_PROXY" not in env


@pytest.mark.parametrize("session_id", ["..", "../settings", "a?b", "", "a%2Fb"])
def test_session_route_rejects_path_syntax(session_id):
    with pytest.raises(ValueError, match="session ID"):
        session_route(session_id)


def test_export_is_exclusive_and_refuses_live_data(tmp_path, workspace):
    output = tmp_path / "session.md"
    assert save_markdown(output, b"# Session\n", workspace)["bytes"] == 10
    with pytest.raises(FileExistsError):
        save_markdown(output, b"replacement", workspace)
    assert output.read_bytes() == b"# Session\n"
    with pytest.raises(ValueError, match="outside"):
        save_markdown(workspace / "data/session.md", b"", workspace)


def test_http_capability_and_error():
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            assert self.headers["x-learnharness-desktop"] == "test-secret"
            self.send_response(404)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":"Unknown chat"}')

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            with pytest.raises(BackendError, match="HTTP 404: Unknown chat"):
                Backend(server.server_port, "test-secret").request("GET", "/api/chats/missing")
        finally:
            server.shutdown()
            worker.join()


@pytest.mark.parametrize("spelling", ["direct", "dotdot", "linked-parent"])
def test_export_refuses_dangling_credential_symlink(tmp_path, workspace, spelling):
    target = tmp_path / "outside-credentials.json"
    try:
        (workspace / "chatgpt-credentials.json").symlink_to(target)
        (tmp_path / "workspace-link").symlink_to(workspace, target_is_directory=True)
    except OSError:
        pytest.skip("This host does not permit creating a test symlink.")
    output = {
        "direct": workspace / "chatgpt-credentials.json",
        "dotdot": workspace / "missing/../chatgpt-credentials.json",
        "linked-parent": tmp_path / "workspace-link/chatgpt-credentials.json",
    }[spelling]
    with pytest.raises(ValueError, match="outside"):
        save_markdown(output, b"# Session\n", workspace)
    assert not target.exists()


def test_export_removes_partial_file_when_flush_fails(tmp_path, workspace):
    pytest.importorskip("resource")
    output = tmp_path / "session.md"
    # Buffered output reaches the disk only on close, so cap the file size there.
    script = (
        "import resource, sys; from pathlib import Path\n"
        "from cli_anything.learnharness.core.sessions import save_markdown\n"
        "resource.setrlimit(resource.RLIMIT_FSIZE, (3, 3))\n"
        "try:\n"
        "    save_markdown(Path(sys.argv[1]), b'# Session\\n', Path(sys.argv[2]))\n"
        "except OSError:\n"
        "    sys.exit(3)\n"
    )
    result = subprocess.run([sys.executable, "-c", script, str(output), str(workspace)],
                            capture_output=True, text=True)
    assert result.returncode == 3, result.stderr
    assert not output.exists()
    assert save_markdown(output, b"# Session\n", workspace)["bytes"] == 10


def test_export_refuses_any_symlink_destination(tmp_path, workspace):
    target = tmp_path / "elsewhere/target.md"
    target.parent.mkdir()
    link = tmp_path / "session.md"
    try:
        link.symlink_to(target)
    except OSError:
        pytest.skip("This host does not permit creating a test symlink.")
    with pytest.raises(ValueError, match="not a symbolic link"):
        save_markdown(link, b"# Session\n", workspace)
    assert not target.exists()


@pytest.mark.parametrize("name", ["data/session.md", "data/chats/session.md", "keys/live-auth.json",
                                  "keys/auth.json", "keys/chatgpt-credentials.json"])
def test_export_refuses_configured_profile(tmp_path, workspace, monkeypatch, name):
    (tmp_path / "data/chats").mkdir(parents=True)
    (tmp_path / "keys").mkdir()
    monkeypatch.setenv("LH_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("LH_AUTH_FILE", str(tmp_path / "keys/live-auth.json"))
    with pytest.raises(ValueError, match="outside"):
        save_markdown(tmp_path / name, b"# Session\n", workspace)
    assert not (tmp_path / name).exists()
    assert save_markdown(tmp_path / "keys/notes.md", b"# Session\n", workspace)["bytes"] == 10
