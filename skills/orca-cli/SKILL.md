---
name: orca-cli
description: >-
  Operate Orca-managed worktrees, folder contexts, terminals, repos, automations, worktree
  comments, and Orca's embedded browser through the `orca` CLI. Use when the user says
  "$orca-cli", "Orca worktree", "child worktree", "spawn codex/claude in a worktree",
  "read/wait/send Orca terminal", "handoff" / "handover" / "give this to another agent",
  "ask/tell/message another agent" (including an agent on a paired Orca server), or
  "Orca browser". Also use for opening, testing, screenshotting, or checking how a local or
  external web page renders while working in Orca, unless the user or project names another
  browser tool; plain HTTP or API calls (curl, fetch) do not need it. Prefer it over raw git
  worktree, ad hoc PTYs, or Computer Use when Orca state is involved. Use Computer Use only
  when a visible window needs GUI control that a CLI, filesystem, or API cannot do.
---

# Orca CLI

This discovery stub loads the version-matched guide from the Orca executable used for this session.

## Resolve the CLI for this session

Choose the executable once and reuse it for every later command:

- If the `ORCA_CLI_COMMAND` environment variable is set, use its value. Orca exports it
  in sessions it starts when it knows their executable, such as WSL terminals and agent
  chats.
- Otherwise, in a dev checkout whose session exposes `ORCA_DEV_REPO_ROOT`, use `orca-dev`.
- Otherwise, on Linux outside an Orca-managed terminal, use `orca-ide`. Never run bare
  `orca` there — outside Orca's terminals it normally resolves to the
  GNOME Orca screen reader (`/usr/bin/orca`) and starts speech on the user's machine.
- Otherwise, use `orca`.

Below, `ORCA` is a placeholder for the executable you resolved. Substitute it before
running anything; do not create a shell variable or run `ORCA` literally. This works the
same way in POSIX shells, PowerShell, and cmd.exe.

If the selected executable cannot run, report its exact error and stop. Do not fall through
to another executable, which could silently target a different Orca build. Exception: on
Windows, when `ORCA_CLI_COMMAND` or `ORCA_TERMINAL_HANDLE` is set (Orca supplied the
executable), a sandboxed shell that reports it as not recognized or access denied before
Orca itself runs cannot read Orca's install. Re-run that command, and later Orca commands,
with escalated permissions before giving up.

## Load the version-matched guide before running Orca commands

```text
ORCA skills get orca-cli
```

Run `skills get` as shown, without `--json`: `--json` packs the guide into one escaped line.
If your tool cuts the middle out of the guide, read only the missing line range rather than
loading the whole guide again. Prefer `--json` for other commands. Use the selected
executable's `--help` for commands or flags the guide does not cover. A
`runtime_unavailable` error is usually transient while Orca is busy or restarting: wait a
few seconds and retry the command. Before retrying a command that changes something, check
whether it already took effect, and reuse any request ID the error names. `ORCA open` can
bring Orca's window to the front over the user's work, so never run it to retry a failed
command. Run it only when the user asks, or when Orca is really not running:
`ORCA status --json` reports `result.app.running: false` and no `result.app.restarting`, or every command, `ORCA status`
included, still cannot connect after about 30 seconds of retries. If a command fails with
`runtime_access_denied`, your sandbox blocked the connection: re-run it with escalated
permissions, and do not run `ORCA open` or restart Orca. If `skills get` is unknown, explain
that updating Orca restores the guide; use `--help` for read-only discovery and do not guess
unsupported commands.

## Verify the target before launching work

For a named repository/workspace, discover its full ID with `ORCA worktree list
--json`, inspect it with `ORCA worktree show --worktree id:<full-id> --json`, and
pass that exact selector to the launch. Check host, path, and branch (when Git).
Do not infer placement from shell cwd or absolute paths in the task prompt.
In particular, orchestration `--worktree current` means the coordinator's
recorded workspace, which can differ from `worktree current` and shell cwd.
Use exact placement when they differ; do not change caller identity to force it.
Verify the returned workspace and handle before follow-up work; the worker must
verify its own cwd/workspace before editing. A mismatch is a recovery condition,
not permission to keep working through absolute paths or launch a duplicate.
This guard also applies when an older bundled guide uses `current` examples.
Coordinator identity (`ORCA_TERMINAL_HANDLE`, `run-use`, `run-show`) lives in the
orchestration skill; load that guide before `run-create`.

## Answering a sealed question

Source-preparation status: these commands are disabled pending completion of the
security boundary and GitHub CI. The host withholds the required capability and
refuses the new question-authority RPCs.

`ORCA agent questions`, `agent answer-question` and `agent question-status` answer
one pending chat question the owner sealed for this bot's Chat, within the option
sets that review allowed. They never create authority: sealing happens in Orca, and
an unsealed, stale, expired or revoked question refuses. Read the loaded guide's
"Answering one sealed question" section before using them, and never answer a
question by another command.
