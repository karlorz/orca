# Linux packaged adapter qualification entry

Partial **source contract** only. Runtime qualification is **unavailable**.
`controllerRuntimeCapability().admitsRuntime` is always false while
`GetUnitByPID` / unit-property transport is absent. Copying
`evidenceSource: 'controller_manager'` cannot admit runtime. The CLI never
imports adapter code. Tests use a labeled fake adapter surface only.

## Implemented

- Typed controller observations and runtime validation of finite safe numbers,
  unique process roles, scenario role set, session identity, and
  runtime+stop+startup within 20 minutes. No manager calls.
- Child-local cgroup sanity (not supervisor trust).
- Outcome coverage: duplicate phases fail; required non-passed phases block
  `completed`. Reports with `finalization: 'child_partial'` or non-capable
  runtime stay `unsupported` even if every listed phase is `passed`.
- Marker collector: subscribe, write, wait on an injected clock/deadline,
  UTF-8 byte bound, CRLF-aware complete lines, unsubscribe/cancel in `finally`.
  A framed response is a complete line equal to the safe-alphabet correlation
  and distinct from the `printf` command line. Echo-only output waits until the
  deadline and is recorded as `timeout`.
- `/proc` PTY observation deduplicates identical `/dev/pts/N` targets and
  re-reads startticks after fd enumeration. Injectable reader for fixtures.
- Manifest open uses `O_RDONLY | O_NOFOLLOW` (Node 24 `fs.constants`), `fstat`,
  and a max+1 read cap. This refuses a final symlink component; it does not
  make the whole path race-free. Stdout only.

## Remaining gaps

- No sd-bus `GetUnitByPID`, inherited admission channel, or controller cleanup proof.
- No immutable-descriptor transport from the controller; `--manifest` is declared input only.
- `runLiveAdapterPhases` remains `runtime_unavailable`.
- Historical 69/74 vs candidate `PROTOCOL_VERSION` stay separate coverage.
- GitHub CI must run the unrun tests, plain-Node guard, and unpack budget.

## Adapter semantics (future controller-admitted path)

`spawn({ attachOnly: true })` results are checked as `PtySpawnResult`
(`id`, `incarnationId`, `isReattach`). Unexpected-new retirement may send a
kill RPC; discovery may unlink stale pid/token; `disconnectOnly` may
checkpoint and `shutdownIfIdle`. Identity is rechecked after attach and before
each write. Post-disconnect must attachOnly again before the second command.
Cleanup errors are codes, not raw `error.message`.
