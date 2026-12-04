# CLI-Anything for LearnHarness

The CLI runs LearnHarness's local Next.js backend and operates on a dedicated
filesystem profile. A new profile starts empty. Choose a profile directory
outside the checkout whose parent already exists. Use the same profile on
subsequent invocations to keep your sessions.

## Install

Install the checkout's Node dependencies with `npm ci` in `workspace/` if
needed. From that directory, install the Python CLI into a virtual environment.

```sh
python3 -m venv /tmp/learnharness-cli
. /tmp/learnharness-cli/bin/activate
python -m pip install -e ../agent-harness
```

An installed CLI can run from any working directory. Set `--workspace` or
`LH_CLI_WORKSPACE` to the checkout's `workspace/` directory when running
elsewhere. Set `--profile` or `LH_CLI_PROFILE` to the dedicated profile path.

## Use

```sh
export LH_CLI_PROFILE="$HOME/learnharness-cli-profile"
cli-anything-learnharness --json session create "Practice fractions" --kind practice
cli-anything-learnharness --json session list
cli-anything-learnharness --json session show SESSION_ID
cli-anything-learnharness session rename SESSION_ID "Fraction practice"
cli-anything-learnharness session export SESSION_ID ./fraction-practice.md
cli-anything-learnharness --json graph show
cli-anything-learnharness
```

Use the ID from `session create` or `session list`. Export requires a new
output path that isn't a symbolic link. It refuses paths inside the checkout's
`data/` profile, inside `$LH_DATA_DIR`, at `$LH_AUTH_FILE`, and credential
files next to either auth file. `graph show` returns the same graph snapshot as the LearnHarness
home view. Inside the REPL, enter the commands without the executable prefix.
Use `help` to list groups and `exit` to close the server. The JSON REPL accepts
newline-delimited commands on stdin and writes one JSON result per successful
command to stdout, including `help` and `--help` output. One-shot `--json`
commands print `--help` as JSON too. Command errors go to stderr and the REPL
continues. One-shot errors return a nonzero status. SIGTERM
stops the local server and exits with status 143.

## Verify

With the virtual environment active, install pytest and run from `workspace/`.

```sh
python -m pip install pytest
CLI_ANYTHING_FORCE_INSTALLED=1 python -m pytest ../agent-harness/cli_anything/learnharness/tests -v -s
```

Each backend invocation first runs `npm run plugins:build-core` and
`npm run plugins:build-authoring`, as `npm run dev` does, then binds to loopback, uses a temporary auth file, and
shares the checkout's isolated Next dev cache with other isolated smoke runs.
Run one backend at a time per checkout. Next dev can regenerate
`workspace/next-env.d.ts` with paths to that generated cache.
