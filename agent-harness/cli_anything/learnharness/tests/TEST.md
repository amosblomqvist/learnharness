# LearnHarness CLI test plan

- `test_core.py` covers profile initialization and refusal, unsafe paths,
  isolated environment, transport errors, export overwrite protection, refusal
  of dangling credential symlinks (including `..` and linked-folder
  spellings), and removal of partial exports.
- `test_full_e2e.py` runs the installed entry point with a real local Next.js
  server and scratch data and auth paths. It covers help, JSON, errors, graph
  inspection, and a REPL create → rename → show → export workflow. A second
  invocation reads back the saved session and verifies a copied fixture export
  contains transcript text. Tests verify Markdown bytes and graph contents.
  JSON REPL `help` and `--help` must emit JSON. A SIGTERM test uses a fake
  `next` script and checks that the local server process exits.
- The live verification command compares the real chats and jobs file names
  before and after the run.

## Test results

Verified on Linux with Python 3.11.18 and Node.js 26.13.1 in a dedicated Python environment. All 19 tests passed. The local backend used copied fixtures and scratch data and auth paths. The real chats and jobs directories gained no files. The wheel contains the CLI entry point and the packaged skill.

The suite covers the CLI subprocess, Next.js HTTP routes, and native Markdown export. Windows and macOS process cleanup and the interactive terminal display were outside this run.

```text
============================= test session starts ==============================
platform linux -- Python 3.11.18, pytest-9.2.0, pluggy-1.7.0 -- /tmp/lh-cli-isolated/bin/python
rootdir: <disposable checkout>/agent-harness
collecting ... collected 19 items

../agent-harness/cli_anything/learnharness/tests/test_core.py::test_profile_persists_only_with_marker PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_checkout_profile_is_refused PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_linked_data_is_refused PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_environment_ignores_live_configuration PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_session_route_rejects_path_syntax[..] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_session_route_rejects_path_syntax[../settings] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_session_route_rejects_path_syntax[a?b] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_session_route_rejects_path_syntax[] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_session_route_rejects_path_syntax[a%2Fb] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_export_is_exclusive_and_refuses_live_data PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_http_capability_and_error 127.0.0.1 - - [04/Dec/2026 09:55:00] "GET /api/chats/missing HTTP/1.1" 404 -
PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_export_refuses_dangling_credential_symlink[direct] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_export_refuses_dangling_credential_symlink[dotdot] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_export_refuses_dangling_credential_symlink[linked-parent] PASSED
../agent-harness/cli_anything/learnharness/tests/test_core.py::test_export_removes_partial_file_when_flush_fails PASSED
../agent-harness/cli_anything/learnharness/tests/test_full_e2e.py::TestCLISubprocess::test_installed_help [_resolve_cli] Using installed command: /tmp/lh-cli-isolated/bin/cli-anything-learnharness
PASSED
../agent-harness/cli_anything/learnharness/tests/test_full_e2e.py::TestCLISubprocess::test_json_repl_help_is_json [_resolve_cli] Using installed command: /tmp/lh-cli-isolated/bin/cli-anything-learnharness
PASSED
../agent-harness/cli_anything/learnharness/tests/test_full_e2e.py::TestCLISubprocess::test_installed_session_and_graph_round_trip [_resolve_cli] Using installed command: /tmp/lh-cli-isolated/bin/cli-anything-learnharness
Verified Markdown: /tmp/pytest-of-wong2014/pytest-0/test_installed_session_and_gra0/fixture transcript.md
[_resolve_cli] Using installed command: /tmp/lh-cli-isolated/bin/cli-anything-learnharness
PASSED
../agent-harness/cli_anything/learnharness/tests/test_full_e2e.py::test_sigterm_stops_local_server [_resolve_cli] Using installed command: /tmp/lh-cli-isolated/bin/cli-anything-learnharness
PASSED

============================= 19 passed in 14.05s ==============================
```
