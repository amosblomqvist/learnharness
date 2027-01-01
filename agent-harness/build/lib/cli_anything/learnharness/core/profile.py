from pathlib import Path


MARKER = ".cli-anything-learnharness"


def open_profile(path: Path, workspace: Path) -> Path:
    requested = path.absolute()
    path = path.resolve()
    # Keep harness data outside the source checkout and the desktop profile.
    live_data = (workspace / "data").resolve()
    if (requested.is_relative_to(workspace.parent)
            or path.is_relative_to(workspace.parent)
            or path.is_relative_to(live_data)
            or live_data.is_relative_to(path)
            or workspace.is_relative_to(path)):
        raise ValueError("Choose a dedicated profile directory outside the LearnHarness checkout.")
    if not path.exists():
        path.mkdir(mode=0o700)
        (path / MARKER).touch(mode=0o600, exist_ok=False)
    if not path.is_dir() or not (path / MARKER).is_file():
        raise ValueError("Choose a new directory or a profile created by this CLI.")
    for entry in path.rglob("*"):
        if entry.is_symlink() or (entry.is_file() and entry.stat().st_nlink != 1):
            raise ValueError("The isolated profile cannot contain linked files.")
    return path
