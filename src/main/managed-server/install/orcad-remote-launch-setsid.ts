import type { OrcadLaunchEnvEntry } from './orcad-host-transport'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { ORCAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  ORCAD_LAUNCH_SPAWNED_MARKER,
  writeOrcadPidAtomicallyCommand
} from './orcad-remote-pid-marker'

// Any stripped BUN_OPTIONS sets the boolean skip signal without shell flag matching.
export const PRESERVE_STRIPPED_BUN_CA_POLICY_SH =
  '{ [ -z "${BUN_OPTIONS:-}" ] || export ORCA_OS_CA_POLICY_SET=1; }'

function launchEnvAssignment([name, value, mode]: OrcadLaunchEnvEntry): string {
  if (mode !== 'keep-existing') {
    return `${assertEnvName(name)}=${quotePosixShell(value)}`
  }
  // Inside "${NAME:-default}" quotes are literal, so only quote-free defaults are expressible.
  if (!/^[A-Za-z0-9._=:,/-]+$/.test(value)) {
    throw new Error(`orcad_launch_env_default_invalid:${name}`)
  }
  return `${assertEnvName(name)}="\${${name}:-${value}}"`
}

function assertEnvName(name: string): string {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
    throw new Error(`orcad_launch_env_name_invalid:${name}`)
  }
  return name
}

/** setsid -f exits its parent, so the exec child records $$; BusyBox uses background setsid without -f. */
export function setsidLaunchTail(
  listenArgv: string,
  readiness: string,
  log: string,
  pidFile: string,
  launchEnv: readonly string[],
  hostEnv: readonly OrcadLaunchEnvEntry[]
): string[] {
  return [
    'orcad_attempt="$(date +%s).$$"; orcad_ticket="$orcad_llock.ticket.$orcad_attempt"; orcad_spid="$orcad_llock.spid.$orcad_attempt"; rm -f "$orcad_spid" "$orcad_spid.tmp" 2>/dev/null; : > "$orcad_ticket" || exit 1;',
    ...launchEnv,
    // Only WSL setsid launches receive this marker.
    `${ORCAD_WSL_HOST_ENV}=1`,
    ...hostEnv.map(launchEnvAssignment),
    'sh -c \'orcad_detach() { if setsid -f true >/dev/null 2>&1; then setsid -f "$@"; ' +
      'else setsid "$@" & fi; }; orcad_detach "$@"\' orcad-detach',
    // Detached child writes its PID, finalizes .orcad-pid-boot while still holding FD 9, then closes FD 9 before exec.
    'sh -c \'[ -e "$3" ] || exit 1; echo $$ > "$1.tmp" && mv -f "$1.tmp" "$1" && [ -e "$3" ] && ' +
      '{ [ -z "$4" ] || [ "$6" != flock ] || { printf "%s\\n%s\\n" "$4" "$5" > "$7.tmp.$$" 2>/dev/null && command mv -f "$7.tmp.$$" "$7" 2>/dev/null || { rm -f "$7.tmp.$$" 2>/dev/null; false; }; }; } && ' +
      'exec 9>&- && umask "$2" && shift 7 && ' +
      `${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS && exec "$@"' orcad-launch "$orcad_spid"`,
    '"$orcad_login_umask" "$orcad_ticket" "$orcad_lboot" "$orcad_lmid" "$orcad_flk" "$orcad_pid-boot" "$orcad_runtime" $orcad_runtime_flags $orcad_launch_v8_flags ${orcad_launch_entry:+"$orcad_launch_entry"}',
    `${listenArgv} > ${readiness} 2>> ${log} < /dev/null && { printf "%s\\n" ${ORCAD_LAUNCH_SPAWNED_MARKER};`,
    'orcad_send=$(($(date +%s) + 5)); while [ ! -s "$orcad_spid" ] && [ "$(date +%s)" -lt "$orcad_send" ]; do orcad_wstep; done; ' +
      'if [ ! -s "$orcad_spid" ]; then rm -f "$orcad_ticket" 2>/dev/null; sleep 0.05 2>/dev/null || :; ' +
      'orcad_bg=$(cat "$orcad_spid" 2>/dev/null); rm -f "$orcad_spid" 2>/dev/null; ' +
      `case "$orcad_bg" in "" | *[!0-9]* ) ;; * ) printf "%s\\n%s\\n" ${ORCAD_LAUNCH_SPAWNED_MARKER} "$orcad_bg"; orcad_wait_exec "$orcad_bg" ;; esac; false; ` +
      'else orcad_bg=$(cat "$orcad_spid" 2>/dev/null); rm -f "$orcad_spid" 2>/dev/null; ' +
      `case "$orcad_bg" in "" | *[!0-9]* ) rm -f "$orcad_ticket" 2>/dev/null; false;; ` +
      `* ) printf "%s\\n%s\\n" ${ORCAD_LAUNCH_SPAWNED_MARKER} "$orcad_bg"; if ${writeOrcadPidAtomicallyCommand('"$orcad_bg"', '$orcad_pid')}; then orcad_wait_exec "$orcad_bg" && { rm -f "$orcad_ticket" 2>/dev/null; cat ${pidFile}; }; ` +
      'else orcad_wait_exec "$orcad_bg"; rm -f "$orcad_ticket" 2>/dev/null; false; fi;; esac; fi; }'
  ]
}
