import json
import shlex
import signal
import sys
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path

import click

from cli_anything.learnharness.core.sessions import save_markdown, session_route
from cli_anything.learnharness.utils.learnharness_backend import Backend, BackendError, start_backend
from cli_anything.learnharness.utils.repl_skin import ReplSkin


@dataclass
class State:
    workspace: Path
    profile: Path | None
    use_json: bool
    resources: ExitStack
    backend: Backend | None = None

    def request(self, *args, **kwargs):
        if self.backend is None:
            if self.profile is None:
                raise ValueError("Set --profile to a dedicated directory outside the checkout.")
            self.backend = self.resources.enter_context(start_backend(self.workspace, self.profile))
        return self.backend.request(*args, **kwargs)

    def emit(self, result):
        click.echo(json.dumps(result, ensure_ascii=False, indent=None if self.use_json else 2))


@click.group(invoke_without_command=True)
@click.option("--workspace", envvar="LH_CLI_WORKSPACE", type=click.Path(path_type=Path, file_okay=False),
              help="LearnHarness workspace directory. Defaults to the working directory.")
@click.option("--profile", envvar="LH_CLI_PROFILE", type=click.Path(path_type=Path, file_okay=False),
              help="Dedicated profile outside the checkout. Created on first use.")
@click.option("--json", "use_json", is_flag=True, help="Emit compact JSON and structured errors.")
@click.pass_context
def cli(ctx, workspace, profile, use_json):
    """Inspect the LearnHarness graph and manage sessions in an isolated profile."""
    if ctx.obj is None:
        resources = ctx.with_resource(ExitStack())
        ctx.obj = State((workspace or Path.cwd()).resolve(), profile, use_json, resources)
    elif workspace is not None or profile is not None or use_json:
        # An inherited environment default is valid inside the REPL.
        for name in ("workspace", "profile", "use_json"):
            if ctx.get_parameter_source(name) == click.core.ParameterSource.COMMANDLINE:
                raise click.UsageError("Set global options when starting the REPL.")
    if ctx.invoked_subcommand is None:
        ctx.invoke(repl)


@cli.group()
def session():
    """List, read, create, rename, and export sessions."""


@session.command("list")
@click.pass_obj
def list_sessions(state):
    """List sessions in the isolated profile."""
    state.emit(state.request("GET", "/api/chats"))


@session.command()
@click.argument("session_id")
@click.pass_obj
def show(state, session_id):
    """Show the session record and transcript."""
    state.emit(state.request("GET", session_route(session_id)))


@session.command()
@click.argument("title")
@click.option("--kind", type=click.Choice(["teach", "practice"]), default="teach", show_default=True)
@click.pass_obj
def create(state, title, kind):
    """Create a learning session."""
    state.emit(state.request("POST", "/api/chats", {"title": title, "kind": kind}))


@session.command()
@click.argument("session_id")
@click.argument("title")
@click.pass_obj
def rename(state, session_id, title):
    """Rename a learning session."""
    state.emit(state.request("PUT", session_route(session_id), {"title": title}))


@session.command()
@click.argument("session_id")
@click.argument("output", type=click.Path(path_type=Path, dir_okay=False))
@click.pass_obj
def export(state, session_id, output):
    """Write a session's native Markdown export to a new file."""
    markdown = state.request("GET", session_route(session_id) + "/markdown", markdown=True)
    state.emit(save_markdown(output, markdown, state.workspace))


@cli.group()
def graph():
    """Inspect the knowledge graph."""


@graph.command("show")
@click.pass_obj
def show_graph(state):
    """Show the graph snapshot served to the home view."""
    state.emit(state.request("GET", "/api/graph"))


def emit_error(error, use_json, skin=None):
    message = error.format_message() if isinstance(error, click.ClickException) else str(error)
    if use_json:
        click.echo(json.dumps({"error": message}), err=True)
    elif skin is not None:
        skin.error(message)
    else:
        click.echo(f"Error: {message}", err=True)


def command_summaries():
    """Return the REPL's top-level commands with their one-line summaries."""
    commands = {name: command.get_short_help_str(limit=1000)
                for name, command in cli.commands.items() if name != "repl"}
    return {**commands, "exit": "Exit"}


def json_help(args, ctx):
    """Return help as one JSON result so stdout stays newline-delimited JSON."""
    if args == ["help"]:
        return {"commands": command_summaries()}
    # Skip the global options that precede a one-shot command.
    value_options = {name for param in cli.params if isinstance(param, click.Option) and not param.is_flag
                     for name in param.opts}
    tokens = iter(args)
    command = cli
    for arg in tokens:
        if command is cli and arg in value_options:
            next(tokens, None)
        elif command is cli and arg.startswith("-"):
            continue
        elif arg.startswith("-") or not isinstance(command, click.Group):
            break
        else:
            command = command.get_command(ctx, arg)
            if command is None:
                raise click.UsageError(f"No such command '{arg}'.")
            ctx = click.Context(command, info_name=arg, parent=ctx)
    return {"help": ctx.get_help()}


@cli.command()
@click.pass_obj
def repl(state):
    """Run multiple commands in one interactive session."""
    skin = ReplSkin("learnharness", version="0.1.0", history_file=str(
        (state.profile or Path.cwd()).resolve() / ".repl-history"
    ))
    # The command transcript can contain learning data. Keep it in memory.
    interactive = sys.stdin.isatty() and not state.use_json
    if interactive:
        from prompt_toolkit import PromptSession
        from prompt_toolkit.history import InMemoryHistory

        prompt = PromptSession(history=InMemoryHistory(), style=skin.get_prompt_style())
        skin.print_banner()
    while True:
        try:
            line = skin.get_input(prompt) if interactive else input()
            args = shlex.split(line)
            if not args:
                continue
            if args[0] in {"exit", "quit"}:
                break
            if state.use_json and (args == ["help"] or "--help" in args):
                state.emit(json_help(args, click.get_current_context().find_root()))
            elif args == ["help"] and interactive:
                skin.help(command_summaries())
            elif args == ["help"]:
                commands = command_summaries()
                width = max(map(len, commands))
                for name, summary in commands.items():
                    click.echo(f"{name:<{width}}  {summary}")
            elif args[0] != "repl":
                cli.main(args, standalone_mode=False, obj=state)
        except EOFError:
            break
        except KeyboardInterrupt:
            break
        except (BackendError, OSError, ValueError, click.ClickException) as error:
            emit_error(error, state.use_json, skin if interactive else None)
    if interactive:
        skin.print_goodbye()


def exit_on_sigterm(signum, frame):
    # Unwind through the context managers so the local server is stopped.
    raise SystemExit(128 + signum)


def main():
    signal.signal(signal.SIGTERM, exit_on_sigterm)
    args = sys.argv[1:]
    try:
        if "--help" in args:
            # Parse without callbacks to learn whether help must be JSON.
            root = cli.make_context(Path(sys.argv[0]).name, list(args), resilient_parsing=True)
            if root.params["use_json"]:
                click.echo(json.dumps(json_help(args, root), ensure_ascii=False))
                return
        cli.main(standalone_mode=False)
    except (BackendError, OSError, ValueError, click.ClickException) as error:
        emit_error(error, "--json" in sys.argv[1:])
        raise SystemExit(getattr(error, "exit_code", 1)) from None
    except (KeyboardInterrupt, click.Abort):
        raise SystemExit(130) from None
