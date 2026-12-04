import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import tempfile
import time
from contextlib import contextmanager

from filelock import FileLock, Timeout

from cli_anything.learnharness.core.profile import open_profile


class BackendError(Exception):
    pass


class Backend:
    def __init__(self, port: int, secret: str):
        self.port = port
        self.secret = secret

    def request(self, method, route, payload=None, *, markdown=False):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        headers = {"x-learnharness-desktop": self.secret}
        body = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(payload).encode()
        try:
            connection.request(method, route, body, headers)
            response = connection.getresponse()
            data = response.read()
            if response.status >= 300:
                message = response.reason
                if response.headers.get_content_type() == "application/json":
                    error = json.loads(data)
                    if isinstance(error, dict):
                        message = error.get("error", message)
                raise BackendError(f"HTTP {response.status}: {message}")
            if markdown and response.headers.get_content_type() == "text/markdown":
                return data
            if not markdown and response.headers.get_content_type() == "application/json":
                return json.loads(data)
            raise BackendError("Unexpected LearnHarness response type.")
        except (OSError, http.client.HTTPException, ValueError) as error:
            raise BackendError(f"LearnHarness request failed: {error}") from error
        finally:
            connection.close()


def server_environment(profile, runtime_home, secret):
    # Avoid inheriting provider, cloud, desktop, or proxy configuration.
    env = {key: os.environ[key] for key in ("PATH", "SystemRoot", "WINDIR", "LANG") if key in os.environ}
    return {
        **env,
        "HOME": str(runtime_home),
        "USERPROFILE": str(runtime_home),
        "APPDATA": str(runtime_home),
        "LOCALAPPDATA": str(runtime_home),
        "XDG_CONFIG_HOME": str(runtime_home),
        "XDG_CACHE_HOME": str(runtime_home),
        "TMPDIR": str(runtime_home),
        "TEMP": str(runtime_home),
        "TMP": str(runtime_home),
        "NODE_ENV": "development",
        "NEXT_TELEMETRY_DISABLED": "1",
        "LH_MOBILE_SMOKE": "1",
        "LH_DATA_DIR": str(profile / "data"),
        "LH_AUTH_FILE": str(runtime_home / "auth.json"),
        "LH_IGNORE_ENV_KEYS": "1",
        "LH_DESKTOP_SERVER": "1",
        "LH_DESKTOP_API_SECRET": secret,
    }


def stop_server(process):
    if os.name == "nt":
        # Next dev starts a child that owns the listener.
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True)
    else:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        if os.name == "nt":
            process.kill()
        else:
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def await_port(process, log_path):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        output = log_path.read_text(encoding="utf-8", errors="replace")
        match = re.search(r"http://(?:localhost|127\.0\.0\.1):(\d+)", output)
        if process.poll() is not None:
            break
        if match and int(match[1]) and "Ready in" in output:
            return int(match[1])
        time.sleep(0.1)
    raise BackendError(f"Local Next.js server failed to start.\n{output[-3000:].strip()}")


def stage_plugins(npm, workspace, env, log, log_path):
    # The npm dev script stages core plugins before Next loads them.
    for script in ("plugins:build-core", "plugins:build-authoring"):
        result = subprocess.run([npm, "run", script], cwd=workspace, env=env,
                                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        if result.returncode:
            output = log_path.read_text(encoding="utf-8", errors="replace")
            raise BackendError(f"npm run {script} failed.\n{output[-3000:].strip()}")


@contextmanager
def start_backend(workspace: Path, profile: Path):
    next_bin = workspace / "node_modules/next/dist/bin/next"
    node = shutil.which("node")
    npm = shutil.which("npm")
    if not node or not npm or not next_bin.is_file():
        raise BackendError("Install Node.js and npm, and run npm ci in the LearnHarness workspace.")
    profile = open_profile(profile, workspace)
    try:
        with FileLock(profile / ".lock", timeout=0), tempfile.TemporaryDirectory(prefix="lh-cli-") as directory:
            runtime_home = Path(directory)
            (runtime_home / "auth.json").write_text("{}\n", encoding="utf-8")
            secret = secrets.token_hex(32)
            env = server_environment(profile, runtime_home, secret)
            log_path = runtime_home / "next.log"
            with log_path.open("wb") as log:
                stage_plugins(npm, workspace, env, log, log_path)
                process = subprocess.Popen(
                    [node, str(next_bin), "dev", "--hostname", "127.0.0.1", "--port", "0"],
                    cwd=workspace,
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    start_new_session=os.name != "nt",
                )
                try:
                    backend = Backend(await_port(process, log_path), secret)
                    yield backend
                finally:
                    stop_server(process)
    except Timeout as error:
        raise BackendError("This isolated profile is already in use.") from error
