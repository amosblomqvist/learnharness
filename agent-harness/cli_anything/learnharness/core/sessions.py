import os
import re
from pathlib import Path
from typing import Mapping, NamedTuple


class ProfilePaths(NamedTuple):
    data_dirs: list[Path]
    credential_dirs: list[Path]
    auth_files: list[Path]


def session_route(session_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", session_id):
        raise ValueError("Use a session ID returned by session list or session create.")
    return f"/api/chats/{session_id}"


def protected_profile_paths(workspace: Path, environ: Mapping[str, str]) -> ProfilePaths:
    """Return the default profile plus any profile configured through the environment."""
    data_dirs, credential_dirs, auth_files = [workspace / "data"], [workspace], []
    if environ.get("LH_DATA_DIR"):
        data_dirs.append(Path(environ["LH_DATA_DIR"]).absolute())
    if environ.get("LH_AUTH_FILE"):
        auth_file = Path(environ["LH_AUTH_FILE"]).absolute()
        auth_files.append(auth_file)
        # Subscription credential files sit next to the auth file.
        credential_dirs.append(auth_file.parent)
    return ProfilePaths(data_dirs, credential_dirs, auth_files)


def is_protected(path: Path, profile: ProfilePaths) -> bool:
    for data in profile.data_dirs:
        for directory in (data, data / "chats", data / "jobs", data / "graph"):
            if path.is_relative_to(directory) or path.is_relative_to(directory.resolve()):
                return True
    if any(path in (auth_file, auth_file.resolve()) for auth_file in profile.auth_files):
        return True
    return (any(path.parent in (directory, directory.resolve()) for directory in profile.credential_dirs)
            and (path.name == "auth.json" or "-credentials.json" in path.name))


def save_markdown(output: Path, markdown: bytes, workspace: Path) -> dict:
    # Resolve every part except the last: ".." and linked folders must not hide the name.
    requested = output.absolute().parent.resolve() / output.name
    profile = protected_profile_paths(workspace, os.environ)
    # Check the requested name too: a dangling link resolves to its missing target.
    if any(is_protected(path, profile) for path in (requested, output.resolve())):
        raise ValueError("Choose an export path outside the LearnHarness profile.")
    if requested.is_symlink():
        raise ValueError("Choose an export path that is not a symbolic link.")
    # Exclusive create refuses a link that appears after the check.
    stream = requested.open("xb")
    try:
        # Closing flushes the buffer, so it can fail too.
        with stream:
            stream.write(markdown)
    except BaseException:
        requested.unlink()
        raise
    return {"path": str(requested), "bytes": len(markdown), "format": "markdown"}
