import { readFile } from 'node:fs/promises'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'
const BOOT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function readKernelBootId(
  read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8')
): Promise<string> {
  let raw: string
  try {
    raw = (await read(BOOT_ID_PATH)).trim()
  } catch {
    throw new QualificationAdmissionError('boot_id_unreadable', 'boot_id_unreadable')
  }
  if (!BOOT_ID_RE.test(raw)) {
    throw new QualificationAdmissionError('boot_id_unreadable', 'boot_id_unreadable')
  }
  return raw
}
