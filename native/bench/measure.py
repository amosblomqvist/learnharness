#!/usr/bin/env python3
"""Measure the Electron app against the native macOS shell (same commit).

    python3 native/bench/measure.py --electron dist/mac-arm64/LearnHarness.app \
        --native dist-native/LearnHarness.app --template <home-template> --runs 5

Several native builds (for example the Node, Bun JIT and Bun AOT servers):

    python3 native/bench/measure.py --app node=<app> --app jit=<app> \
        --app aot=<app> --template <home-template> --runs 5

Every --app is driven as a native app; its label names it in the results.

Each run copies <home-template> (a fake home with a configured data folder) to
a fresh directory and starts the app with CFFIXED_USER_HOME pointing at it,
so the run never reads or writes the real user's data. (WebKit's own website
data for com.learnharness.native is cleared before each native run.)

Apps start through LaunchServices (open -n --env ...), as from the Dock.

Per run it records:
  window_ms   (--launch-only --probe) `open` until the first app window is on
              screen, polled every 5 ms through CGWindowList
  launch_ms   `open` until the composer ("What do you want to learn?") is in the
              accessibility tree (agent-desktop snapshot poll; same probe for both)
  rss_launch  RSS sum of every app process, 10 s after the composer appeared
  footprint_* phys_footprint sum (Activity Monitor "Memory"), same moments
  rss_used    RSS sum after opening a lesson, sending a message and waiting for
              the streamed reply to end (local mock model, see README)

App processes: the main process and all its descendants, plus (native) the
WebKit XPC helpers whose responsible process is the app, found through
responsibility_get_pid_responsible_for_pid (libSystem, private but stable).
Needs agent-desktop with Accessibility permission. macOS only.
"""
import argparse, ctypes, re, json, os, shutil, signal, statistics, subprocess, sys, tempfile, time

_lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
_resp = _lib.responsibility_get_pid_responsible_for_pid
_resp.argtypes = [ctypes.c_int]
_resp.restype = ctypes.c_int


def ps_table():
    out = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,rss=,comm="], capture_output=True, text=True).stdout
    rows = []
    for line in out.splitlines():
        parts = line.split(None, 3)
        if len(parts) == 4:
            rows.append((int(parts[0]), int(parts[1]), int(parts[2]), parts[3]))
    return rows


def app_processes(root):
    rows = ps_table()
    children = {}
    for pid, ppid, _, _ in rows:
        children.setdefault(ppid, []).append(pid)
    tree, stack = set(), [root]
    while stack:
        pid = stack.pop()
        if pid in tree:
            continue
        tree.add(pid)
        stack.extend(children.get(pid, []))
    for pid, ppid, _, comm in rows:
        if "com.apple.WebKit" in comm and _resp(pid) == root:
            tree.add(pid)
    return [(pid, rss, comm) for pid, _, rss, comm in rows if pid in tree]


def rss_mb(root):
    procs = app_processes(root)
    return round(sum(r for _, r, _ in procs) / 1024, 1), procs


def footprint_mb(procs):
    """phys_footprint (Activity Monitor's "Memory") summed over the processes."""
    args = ["footprint", "--noCategories", "-f", "bytes"]
    for pid, _, _ in procs:
        args += ["-p", str(pid)]
    out = subprocess.run(args, capture_output=True, text=True).stdout
    found = {int(m.group(1)): int(m.group(2)) for m in re.finditer(r"\[(\d+)\]: \S+\s+Footprint: (\d+) B", out)}
    # `-p` falls back to a process-NAME match for an unreadable pid: keep ours only.
    ours = {pid for pid, _, _ in procs}
    return round(sum(v for k, v in found.items() if k in ours) / 1048576, 1)


def ad(*args, timeout=60):
    res = subprocess.run(["agent-desktop", *args], capture_output=True, text=True, timeout=timeout)
    try:
        return json.loads(res.stdout)
    except json.JSONDecodeError:
        return {"ok": False, "raw": res.stdout + res.stderr}


def refs(tree, out=None):
    out = [] if out is None else out
    if "ref_id" in tree:
        out.append((tree["ref_id"], tree.get("role"), tree.get("name", ""), tree.get("value")))
    for child in tree.get("children", []):
        refs(child, out)
    return out


def find_ref(pattern_role, pattern_name, tries=5):
    for _ in range(tries):
        snap = ad("snapshot", "--app", "LearnHarness", "-i", "--compact")
        if snap.get("ok"):
            for ref, role, name, _ in refs(snap["data"]["tree"]):
                if role == pattern_role and pattern_name in (name or ""):
                    return ref
        time.sleep(0.7)
    return None


CDP_PORT = 9333
PROBE = None
MOCK_LOG = None


def mock_requests():
    if not MOCK_LOG or not os.path.exists(MOCK_LOG):
        return None
    with open(MOCK_LOG) as fh:
        return sum("chat/completions" in line for line in fh)


def use_the_app(kind):
    """Open the saved lesson, send one message, wait for the reply to end."""
    session = find_ref("button", "Teach me binary search") or find_ref("link", "Teach me binary search")
    if session:
        ad("click", session)
        time.sleep(2)
    box = find_ref("textfield", "Ask, answer, or steer") or find_ref("textfield", "What do you want to learn")
    if not box:
        return "no composer"
    ad("focus", box)
    text = "Explain it again with an example"
    if kind == "electron":
        # Chromium's editor ignores accessibility set-value; insert at page level.
        subprocess.run(["node", os.path.join(os.path.dirname(__file__), "cdp-insert.mjs"), str(CDP_PORT), text], capture_output=True, timeout=20)
    else:
        ad("set-value", box, text)
    time.sleep(0.5)
    before = mock_requests()
    send = find_ref("button", "Send") or find_ref("button", "Start session")
    if not send:
        return "no send button"
    ad("click", send)
    # The mock streams ~170 words at 120 ms; wait for the stop control to go away.
    deadline = time.time() + 60
    time.sleep(3)
    while time.time() < deadline:
        if not find_ref("button", "Stop", tries=1):
            break
        time.sleep(1)
    time.sleep(5)
    after = mock_requests()
    if before is not None and after == before:
        return "not sent"
    return "ok"


def wait_for_composer(t0, timeout=60):
    """Poll the accessibility tree until the composer exists. One poll takes
    about 100-250 ms, which bounds the resolution (same probe for both apps)."""
    while time.perf_counter() - t0 < timeout:
        snap = ad("snapshot", "--app", "LearnHarness", "-i", "--compact", timeout=20)
        if snap.get("ok") and any(role == "textfield" and "What do you want to learn" in (name or "") for _, role, name, _ in refs(snap["data"]["tree"])):
            return round((time.perf_counter() - t0) * 1000)
        time.sleep(0.05)
    return None


def app_pid(exe, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        out = subprocess.run(["pgrep", "-n", "-f", f"^{exe}( |$)"], capture_output=True, text=True).stdout.split()
        if out:
            return int(out[0])
        time.sleep(0.05)
    raise RuntimeError(f"{exe} did not start")


def stop(pid, exe):
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    deadline = time.time() + 15
    while time.time() < deadline and subprocess.run(["pgrep", "-f", exe], capture_output=True).returncode == 0:
        time.sleep(0.3)
    subprocess.run(["pkill", "-9", "-f", exe], capture_output=True)
    time.sleep(3)


def run_once(label, app, template, launch_only=False):
    kind = "electron" if label == "electron" else "native"
    home = tempfile.mkdtemp(prefix=f"lh-bench-{kind}-")
    shutil.rmtree(home)
    shutil.copytree(template, home, symlinks=True)
    if kind == "native":
        # WebKit's helpers keep website data under the REAL home (they ignore
        # CFFIXED_USER_HOME). Clear the test app's own copy: every run starts cold.
        lib = os.path.expanduser("~/Library")
        for d in ("WebKit/com.learnharness.native", "Caches/com.learnharness.native", "HTTPStorages/com.learnharness.native"):
            shutil.rmtree(os.path.join(lib, d), ignore_errors=True)
    app = os.path.abspath(app)
    exe = os.path.join(app, "Contents", "MacOS", "LearnHarness")
    # LaunchServices launch (as from the Dock): the app is its own responsible
    # process, so WebKit's XPC helpers can be attributed to it.
    extra = []
    if kind == "electron":
        extra = ["--use-mock-keychain"] + ([] if launch_only else [f"--remote-debugging-port={CDP_PORT}"])
    cmd = ["open", "-n", "--env", f"CFFIXED_USER_HOME={home}", app] + (["--args", *extra] if extra else [])
    t0 = time.perf_counter()
    if launch_only and PROBE:
        # window-probe runs `open` itself and times the first on-screen window.
        probe = subprocess.Popen([PROBE, "60", *cmd[1:]], stdout=subprocess.PIPE, text=True)
    else:
        probe = None
        subprocess.run(cmd, check=True)
    pid = app_pid(exe)
    launch_ms = wait_for_composer(t0)
    if launch_only:
        window_ms = json.loads(probe.communicate(timeout=70)[0])["window_ms"] if probe else None
        stop(pid, exe)
        shutil.rmtree(home, ignore_errors=True)
        return {"launch_ms": launch_ms, "window_ms": window_ms}
    time.sleep(10)
    rss_launch, procs_launch = rss_mb(pid)
    fp_launch = footprint_mb(procs_launch)
    status = use_the_app(kind)
    rss_used, procs_used = rss_mb(pid)
    fp_used = footprint_mb(procs_used)
    stop(pid, exe)
    shutil.rmtree(home, ignore_errors=True)
    return {
        "launch_ms": launch_ms, "rss_launch_mb": rss_launch, "rss_used_mb": rss_used, "use": status,
        "footprint_launch_mb": fp_launch, "footprint_used_mb": fp_used,
        "processes_launch": len(procs_launch), "processes_used": len(procs_used),
        "breakdown_used": sorted(((os.path.basename(c), round(r / 1024, 1)) for _, r, c in procs_used), key=lambda x: -x[1]),
    }


def du_mb(path):
    out = subprocess.run(["du", "-sk", path], capture_output=True, text=True).stdout.split()[0]
    return round(int(out) / 1024, 1)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--electron")
    p.add_argument("--native")
    p.add_argument("--app", action="append", default=[], help="label=path of a native app build; repeatable")
    p.add_argument("--template", required=True, help="fake home with Library/Application Support/<app>/ prepared")
    p.add_argument("--runs", type=int, default=5)
    p.add_argument("--out", default="-")
    p.add_argument("--launch-only", action="store_true", help="only time launches (no memory, no interaction)")
    p.add_argument("--probe", help="compiled native/bench/window-probe.swift (launch-only: window-on-screen time)")
    p.add_argument("--mock-log", help="the mock model server's log, to confirm each run really sent a message")
    a = p.parse_args()
    global MOCK_LOG
    MOCK_LOG = a.mock_log
    global PROBE
    PROBE = a.probe
    apps = [(k, v) for k, v in (("electron", a.electron), ("native", a.native)) if v]
    apps += [tuple(spec.split("=", 1)) for spec in a.app]
    if not apps:
        p.error("give --electron/--native or --app label=path")
    result = {"bundle_mb": {k: du_mb(v) for k, v in apps}, "runs": {k: [] for k, _ in apps}}
    for kind, app in apps:
        print(f"[bench] {kind}: warm-up run (discarded)", file=sys.stderr)
        run_once(kind, app, a.template, a.launch_only)
    for i in range(a.runs):  # interleaved so drift hits both alike
        for kind, app in apps:
            r = run_once(kind, app, a.template, a.launch_only)
            print(f"[bench] {kind} run {i + 1}: {r}" if a.launch_only else f"[bench] {kind} run {i + 1}: {r['launch_ms']} ms, {r['rss_launch_mb']} MB → {r['rss_used_mb']} MB ({r['use']})", file=sys.stderr)
            result["runs"][kind].append(r)
    summary = {}
    for kind, runs in result["runs"].items():
        ok = [r for r in runs if r["launch_ms"] is not None]
        summary[kind] = {"launch_ms_median": statistics.median(r["launch_ms"] for r in ok) if ok else None}
        win = [r["window_ms"] for r in runs if r.get("window_ms") is not None]
        if win:
            summary[kind]["window_ms_median"] = statistics.median(win)
        if not a.launch_only:
            summary[kind]["rss_launch_mb_median"] = statistics.median(r["rss_launch_mb"] for r in runs)
            used = [r["rss_used_mb"] for r in runs if r["use"] == "ok"]
            summary[kind]["rss_used_mb_median"] = statistics.median(used) if used else None
            summary[kind]["runs_with_message_sent"] = len(used)
            summary[kind]["footprint_launch_mb_median"] = statistics.median(r["footprint_launch_mb"] for r in runs)
            fp_used = [r["footprint_used_mb"] for r in runs if r["use"] == "ok"]
            summary[kind]["footprint_used_mb_median"] = statistics.median(fp_used) if fp_used else None
    result["summary"] = summary
    text = json.dumps(result, indent=2)
    if a.out == "-":
        print(text)
    else:
        with open(a.out, "w") as fh:
            fh.write(text + "\n")
    print(json.dumps(summary, indent=2), file=sys.stderr)


if __name__ == "__main__":
    main()
