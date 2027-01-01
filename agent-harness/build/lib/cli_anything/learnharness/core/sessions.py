import re
from pathlib import Path


def session_route(session_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", session_id):
        raise ValueError("Use a session ID returned by session list or session create.")
    return f"/api/chats/{session_id}"


def save_markdown(output: Path, markdown: bytes, workspace: Path) -> dict:
    requested = output.absolute()
    output = output.resolve()
    data = workspace / "data"
    protected_dirs = (data, data / "chats", data / "jobs", data / "graph")
    if (requested.is_relative_to(data)
            or any(output.is_relative_to(directory.resolve()) for directory in protected_dirs)
            or (output.parent == workspace
                and (output.name == "auth.json" or "-credentials.json" in output.name))):
        raise ValueError("Choose an export path outside the LearnHarness profile.")
    with output.open("xb") as stream:
        try:
            stream.write(markdown)
        except BaseException:
            stream.close()
            output.unlink()
            raise
    return {"path": str(output), "bytes": len(markdown), "format": "markdown"}
