---
name: cli-anything-learnharness
description: Use the LearnHarness CLI to inspect learning sessions and the knowledge graph, create or rename sessions, and export native Markdown from an isolated LearnHarness profile.
---

# LearnHarness CLI

Install the Node dependencies in the LearnHarness checkout's `workspace/`
directory and install the Python package from `agent-harness/` into a Python
3.10+ virtual environment. The installed command is `cli-anything-learnharness`.

Provide `--workspace PATH` (or `LH_CLI_WORKSPACE`) if the current directory
isn't the checkout's `workspace/` directory. Use `--profile PATH` (or
`LH_CLI_PROFILE`) with a dedicated path outside the checkout. The CLI creates
the profile if its parent exists and keeps the learning records there. Use a
fresh profile when testing.

## Commands

| Command | Result |
| --- | --- |
| `session list` | Session summaries |
| `session show SESSION_ID` | Session record and transcript |
| `session create TITLE [--kind teach\|practice]` | Created ID and title |
| `session rename SESSION_ID TITLE` | Updated title |
| `session export SESSION_ID OUTPUT` | Native Markdown written to a new path |
| `graph show` | Knowledge graph snapshot |
| `repl` | Interactive mode, also the default with no command |

Pass global flags before the command. For example, from `workspace/`:

```sh
export LH_CLI_PROFILE="$HOME/learnharness-cli-profile"
cli-anything-learnharness --json session create "Fractions" --kind practice
cli-anything-learnharness --json session list
cli-anything-learnharness --json session export SESSION_ID ./fractions.md
```

Take `SESSION_ID` from the create or list result. In JSON mode the CLI writes
results to stdout and errors to stderr. One-shot errors exit nonzero. The REPL
continues after command errors and shuts down its local server on `exit`, EOF
or SIGTERM.