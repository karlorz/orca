# Linux packaged adapter qualification

Adapter runtime qualification is **unavailable**.
`controllerRuntimeCapability().admitsRuntime` remains `false`
(`cloud01_inert_proof_absent`); `unsupportedPrivateLifecycle` rejects private
daemon and PTY creation. An inert-control receipt supplies no runtime admission.

## Entries and source boundary

| Plain-Node entry | Contract |
| --- | --- |
| `daemon-adapter-qualification-entry.js` | Existing adapter manifest reads and `child_partial` report. |
| `daemon-adapter-qualification-controller-entry.js` | Privileged external controller; explicit `--inert-normal-exit`, bounded control plan through non-TTY stdin. |
| `daemon-adapter-qualification-inert-entry.js` | Fixed write-free probe; strict bootstrap, 15-second wait, exit status only. |

The controller source creates one uniquely named transient service through the
Linux system-manager bus. The probe is its sole executable. The controller
stays outside that service and independently observes manager and kernel state.
Build inputs, unpacked entry inventory, plain-Node isolation guard, packaging
inventory and knip register both new entries. Their packaged import closures
and runtime behavior require CI and controlled-host evidence.

## Control plan and host prerequisites

The exact-key `orca.daemon-adapter-qualification.control-plan/v1` schema fixes
mode, lowercase run/source hashes, a 90-second schedule, dedicated account,
immutable artifact inventory and evidence destination. A separate bootstrap
schema contains correlation, probe digest, expiry and the fixed wait. Input is
capped at 65536 bytes with strict UTF-8 and a five-second stdin allowance.

The future host grant must approve these source-contract destinations and the
account strategy before creating anything:

- `/opt/orca-qualification-156/<artifact-set-sha256>`: root-owned standalone
  Node executable, both entry files and their enumerated `chunks/node-*.js`.
- `orca-q156-<first-eight-run-hex>`: pre-created dedicated UID/GID, idle at
  preflight, with creation and permission policy separately approved.
- `/var/lib/orca-qualification-156/evidence/<run-id>`: exclusive root-owned
  evidence reservation, retained journal and final receipt.
- `orca-qual-156-<run-id>.service`: exclusive transient service name.

The controller refuses inherited production identity, unsafe artifact ownership,
collisions and manager-wide environment assignments. Its fixed service policy
clears service environment inputs and selected interpreter/production variables;
trusted process observation checks the resulting workload identity and environment.
These checks assume a trusted administrator, immutable host-owned artifacts,
ordinary local filesystems and sole management of the reserved unit name.
Separate readback and StopUnit calls supply no atomic replacement protection
against a competing privileged actor.

## Lifecycle and evidence

The controller journals preflight, reservation and start intent before creation.
`StartTransientUnit` uses mode `fail`, empty auxiliary units, fixed `a(sasb)`
ExecStart and `ay` stdin bytes. Returned start/stop job paths record queueing.
Live identity binds boot ID, reserved unit, InvocationID, MainPID/start ticks,
executable, cgroup path/inode and dedicated UID. Invocation-addressed object
paths are corroborated through identity properties.

Policy readback covers Type=exec, Restart=no, RuntimeMax=30 seconds,
randomized extra=0, startup/stop timeouts=5 seconds, control-group kill mode,
SIGKILL enabled, empty ExecStop/ExecStopPost, at most one CPU, 1 GiB memory,
zero swap and 64 tasks. Kernel observations independently check cgroup limits,
membership and process identity. The normal-exit case supplies normal cleanup
evidence; RuntimeMax enforcement needs its separately approved deadline case.

All stages share one monotonic deadline capped by plan expiry, with 20 seconds
reserved before entering cleanup. Manager calls receive the remaining bounded
allowance. An ambiguous start gets one reconciliation under its reserved name;
creation is never retried. Cleanup stops only the corroborated invocation.
A fast exit before initial identity capture leaves the proof incomplete.

`RefUnit` retains metadata while connected. Finalization requires terminal
manager state without a pending job, recursively empty cgroup/process evidence,
and a durable bounded receipt. Missing cgroup files require corroborating process
absence and retained prior identity. Permission errors and manager loss leave
cleanup unverified. References are released after final evidence is durable.
Controller loss leaves retained partial evidence and the finite service policy;
an approved recovery inspection must establish cleanup independently.

Journal and receipt total are capped at 1 MiB. Fields and failure codes are
bounded and secret-free. Storage keeps its evidence on failures. JavaScript
operation deadlines bound waiting; an already submitted filesystem operation
can still finish after a timeout. A later host grant must provide a bounded,
SSH-independent controller launch and approve evidence retention.

## Existing adapter observation

The system-bus wrapper uses `/run/dbus/system_bus_socket`, EXTERNAL UID,
`noAutoStart`, and secret-free transport errors. The shared D-Bus codec still
serves session Secret Service connections. Exact `OK <32-hex-guid>\r\n`
authentication remains required. Existing runtime manifests/reports keep their
separate schema and `child_partial` finalization.

## Verification and approval gates

The lifecycle tests inject a typed host context at the orchestration boundary.
They keep canonical plans, the real manager controller, receipt serializers and
monotonic budget; kernel/filesystem observations and evidence storage are
simulated in memory. They establish no host enforcement or fsync durability
claim. The packaged entry supplies the real host defaults; stdin and environment
provide no host-context override.

This batch is source-only. New tests are unrun; local Orca validation on macOS
requires exact owner authorization, and the standing validation path is GitHub
CI. Source publication/CI dispatch, account creation, artifact installation,
host execution, runtime admission, private lifecycle, release and production
migration each require their separate approval. Current host versions,
permissions, available space and account/unit/path collisions need fresh
read-only review before an execution proposal. Existing production panes and
December18 GATE/December21 hold remain protected by item156 acceptance.
