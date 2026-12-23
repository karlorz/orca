import { CONTROL_MAX_INPUT_BYTES } from './daemon-adapter-qualification-control-plan'
import { parseControlBootstrap } from './daemon-adapter-qualification-control-bootstrap'
import { readInheritedAdmissionBytes, readProcessStdinCapped } from './daemon-adapter-qualification-stdin'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export async function runInertProbe(argv: string[]): Promise<void> {
  if (process.platform !== 'linux' || !process.getuid || process.getuid() === 0 ||
      process.geteuid?.() === 0 || process.stdin.isTTY ||
      argv.length !== 1 || argv[0] !== '--inert-normal-exit') {
    throw new QualificationAdmissionError('control_probe', 'control_probe')
  }
  const raw = await readInheritedAdmissionBytes({
    mode: 'data', read: readProcessStdinCapped, deadlineMs: 5_000
  }, CONTROL_MAX_INPUT_BYTES)
  if (!raw) {
    throw new QualificationAdmissionError('control_probe', 'control_probe')
  }
  const bootstrap = parseControlBootstrap(raw, Date.now())
  await new Promise<void>((resolve) => setTimeout(resolve, bootstrap.waitMs))
}

if (!process.env.VITEST && !process.env.ORCA_DAEMON_ENTRY_LOAD_CHECK) {
  void runInertProbe(process.argv.slice(2)).then(
    () => { process.exitCode = 0 },
    () => {
      process.stdin.destroy()
      process.exitCode = 2
    }
  )
}
