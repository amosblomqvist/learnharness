import re
from pathlib import Path


def session_route(session_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", session_id):
        raise ValueError("Use a session ID returned by session list or session create.")
    return f"/api/chats/{session_id}"


def is_credential(path: Path, workspace: Path) -> bool:
    return (path.parent in (workspace, workspace.resolve())
            and (path.name == "auth.json" or "-credentials.json" in path.name))


def save_markdown(output: Path, markdown: bytes, workspace: Path) -> dict:
    # Resolve every part except the last: ".." and linked folders must not hide the name.
    requested = output.absolute().parent.resolve() / output.name
    output = output.resolve()
    data = workspace / "data"
    protected_dirs = (data, data / "chats", data / "jobs", data / "graph")
    # Check the requested name too: a dangling link resolves to its missing target.
    if (requested.is_relative_to(data)
            or any(output.is_relative_to(directory.resolve()) for directory in protected_dirs)
            or any(is_credential(path, workspace) for path in (requested, output))):
        raise ValueError("Choose an export path outside the LearnHarness profile.")
    stream = output.open("xb")
    try:
        # Closing flushes the buffer, so it can fail too.
        with stream:
            stream.write(markdown)
    except BaseException:
        output.unlink()
        raise
    return {"path": str(output), "bytes": len(markdown), "format": "markdown"}
