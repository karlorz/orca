import { constants } from 'node:fs'
import { open, lstat, readlink } from 'node:fs/promises'
import { openDirectory } from '../../../shared/open-directory'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'
import type { ControlBudget } from './daemon-adapter-qualification-control-budget'

export function controlIoError(): never {
  throw new QualificationAdmissionError('control_files', 'control_files')
}

export function isControlMissing(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
}

export async function controlRead(path: string, maxBytes: number, budget: ControlBudget): Promise<Buffer> {
  budget.check()
  const file = await budget.within(open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  try {
    const stat = await budget.within(file.stat())
    if (!stat.isFile() || stat.size > maxBytes) {
      controlIoError()
    }
    const bytes = Buffer.alloc(maxBytes + 1)
    let length = 0
    while (length < bytes.length) {
      budget.check()
      const result = await budget.within(file.read(bytes, length, bytes.length - length, null))
      if (result.bytesRead === 0) {
        break
      }
      length += result.bytesRead
    }
    if (length > maxBytes) {
      controlIoError()
    }
    return bytes.subarray(0, length)
  } finally {
    await file.close()
  }
}

export async function controlText(path: string, maxBytes: number, budget: ControlBudget): Promise<string> {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await controlRead(path, maxBytes, budget))
  } catch (error) {
    if (isControlMissing(error)) {
      throw error
    }
    controlIoError()
  }
}

export async function controlNames(path: string, max: number, budget: ControlBudget): Promise<string[]> {
  budget.check()
  const dir = await budget.within(openDirectory(path))
  const names: string[] = []
  try {
    while (true) {
      budget.check()
      const entry = await budget.within(dir.read())
      if (!entry) {
        break
      }
      if (names.length >= max) {
        controlIoError()
      }
      names.push(entry.name)
    }
  } finally {
    await dir.close()
  }
  return names
}

export async function controlLink(path: string, budget: ControlBudget): Promise<string> {
  budget.check()
  const link = await budget.within(readlink(path))
  if (link.length > 4096) {
    controlIoError()
  }
  return link
}

export async function protectedControlPath(path: string, directory: boolean, budget: ControlBudget): Promise<void> {
  if (!path.startsWith('/') || path.split('/').some((part) => part === '.' || part === '..')) {
    controlIoError()
  }
  const components = path.split('/').filter(Boolean)
  let current = ''
  for (let index = 0; index < components.length; index++) {
    current += `/${components[index]}`
    budget.check()
    const stat = await budget.within(lstat(current))
    const isDirectory = index < components.length - 1 || directory
    if (stat.uid !== 0 || stat.isSymbolicLink() || (stat.mode & 0o022) !== 0 ||
        (isDirectory ? !stat.isDirectory() : !stat.isFile())) {
      controlIoError()
    }
  }
}
