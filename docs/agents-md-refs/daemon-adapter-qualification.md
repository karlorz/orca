# Linux packaged adapter qualification entry

Partial supervisor source. Runtime qualification is **unavailable**.
`controllerRuntimeCapability().admitsRuntime` is always `false`
(`cloud01_inert_proof_absent`). Unit tests and CI cannot certify runtime.
There is no private daemon or PTY creation in this tree
(`unsupportedPrivateLifecycle`).

## Implemented

- System bus: `/run/dbus/system_bus_socket`, EXTERNAL uid, `noAutoStart`.
  Connect failures map to `system_bus_unavailable` without raw `Error.message`.
- Handshake: exact `OK <32-hex-guid>\\r\\n` via `parseDbusAuthOk`. Extra bytes
  are rejected. Session Secret Service still uses `allowStartService: true`.
- Manager reads GetUnitByPID and Properties.Get. KillMode/SendSIGKILL/Type
  come from `org.freedesktop.systemd1.Service`. ControlGroup/InvocationID/
  ActiveEnterTimestampMonotonic come from Unit. Infinity timestamps refuse.
  Live units map through `controllerUnitFromLive` including `execStopPost`.
- Stdin data channel is explicit (`mode: 'data'`). TTY/none never treat JSON
  presence as a proven one-run channel. Strict UTF-8 (`TextDecoder` fatal).
  Unique-invocation replay is a controller/manifest duty, not this helper.
- `openControllerTransport` is not controller trust; live observation uses
  `observeLiveManager`. Reports stay `child_partial`.

## Remaining

cloud01 inert proof, controller cleanup, external transient service for
private daemons, CI for unrun tests. No production migration.
