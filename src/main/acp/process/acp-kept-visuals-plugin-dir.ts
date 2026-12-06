import { posix, win32 } from 'node:path'
import { readProcessCommandLine } from '../../daemon/endpoint/identity/daemon-process-inspection'

export type KeptVisualsPluginDir = 'present' | 'absent' | 'unreadable' | 'unknown'

const PLUGIN_DIR_FLAG = '--plugin-dir'
const PLUGIN_DIR_EQUALS = '--plugin-dir='

function pathImpl(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix
}

function isStandalonePluginDirFlag(token: string): boolean {
  return token === PLUGIN_DIR_FLAG
}

function pluginDirEqualsValue(token: string): string | null {
  return token.startsWith(PLUGIN_DIR_EQUALS) ? token.slice(PLUGIN_DIR_EQUALS.length) : null
}

function isPsTerminator(token: string): boolean {
  return token.startsWith('-') || token === 'stdio'
}

function nulArgvTokens(commandLine: string): string[] {
  const argv = commandLine.split('\0')
  if (argv.at(-1) === '') {
    argv.pop()
  }
  return argv
}

function tokenizePsCommandLine(commandLine: string): { tokens: string[]; unbalanced: boolean } {
  const tokens: string[] = []
  let unbalanced = false
  const text = commandLine.trim()
  let index = 0
  while (index < text.length) {
    while (index < text.length && /\s/.test(text[index]!)) {
      index += 1
    }
    if (index >= text.length) {
      break
    }
    const quote = text[index]
    if (quote === '"' || quote === "'") {
      index += 1
      let value = ''
      let closed = false
      while (index < text.length) {
        if (text[index] === quote) {
          closed = true
          index += 1
          break
        }
        value += text[index]
        index += 1
      }
      if (!closed) {
        unbalanced = true
      }
      tokens.push(value)
      continue
    }
    let value = ''
    while (index < text.length && !/\s/.test(text[index]!)) {
      const next = text[index]!
      if (next === '"' || next === "'") {
        index += 1
        let closed = false
        while (index < text.length) {
          if (text[index] === next) {
            closed = true
            index += 1
            break
          }
          value += text[index]
          index += 1
        }
        if (!closed) {
          unbalanced = true
        }
        break
      }
      value += next
      index += 1
    }
    tokens.push(value)
  }
  return { tokens, unbalanced }
}

function collectPluginDirs(
  tokens: readonly string[],
  encoding: 'argv' | 'ps'
): { dirs: string[]; uncertain: boolean } {
  const dirs: string[] = []
  let uncertain = false
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    const equals = pluginDirEqualsValue(token)
    if (equals !== null) {
      if (equals.length === 0) {
        uncertain = true
      } else {
        dirs.push(equals)
      }
      const following = tokens[index + 1]
      if (encoding === 'ps' && following !== undefined && !isPsTerminator(following)) {
        uncertain = true
      }
      continue
    }
    if (!isStandalonePluginDirFlag(token)) {
      continue
    }
    const next = tokens[index + 1]
    if (next === undefined) {
      uncertain = true
      continue
    }
    if (encoding === 'argv' && next.startsWith('--') && next.length > 0) {
      uncertain = true
      continue
    }
    if (next.length === 0) {
      uncertain = true
      index += 1
      continue
    }
    dirs.push(next)
    index += 1
    const following = tokens[index + 1]
    if (encoding === 'ps' && following !== undefined && !isPsTerminator(following)) {
      uncertain = true
    }
  }
  return { dirs, uncertain }
}

export function inspectPluginDirCommandLine(commandLine: string): {
  encoding: 'argv' | 'ps'
  dirs: string[]
  uncertain: boolean
} {
  if (commandLine.includes('\0')) {
    const collected = collectPluginDirs(nulArgvTokens(commandLine), 'argv')
    return { encoding: 'argv', dirs: collected.dirs, uncertain: collected.uncertain }
  }
  const scanned = tokenizePsCommandLine(commandLine)
  const collected = collectPluginDirs(scanned.tokens, 'ps')
  return {
    encoding: 'ps',
    dirs: collected.dirs,
    uncertain: scanned.unbalanced || collected.uncertain
  }
}

/** `--plugin-dir` values: NUL argv takes exactly one operand; ps text is split on whitespace. */
export function pluginDirsFromCommandLine(commandLine: string): string[] {
  return inspectPluginDirCommandLine(commandLine).dirs
}

export function lexicalAbsolutePluginDir(value: string, platform: NodeJS.Platform): string | null {
  const impl = pathImpl(platform)
  if (!impl.isAbsolute(value)) {
    return null
  }
  const normalized = impl.normalize(value)
  if (!impl.isAbsolute(normalized)) {
    return null
  }
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function pluginDirPathsMatch(
  observed: string,
  expected: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const left = lexicalAbsolutePluginDir(observed, platform)
  const right = lexicalAbsolutePluginDir(expected, platform)
  return left !== null && right !== null && left === right
}

function isPositivePid(pid: number | null): pid is number {
  return pid !== null && Number.isInteger(pid) && pid > 0
}

export async function observeKeptVisualsPluginDir(input: {
  pluginDir: string
  pid: number | null
  readCommandLine?: (pid: number) => Promise<string | undefined>
  platform?: NodeJS.Platform
}): Promise<KeptVisualsPluginDir> {
  const platform = input.platform ?? process.platform
  const expected = lexicalAbsolutePluginDir(input.pluginDir, platform)
  if (expected === null) {
    return 'unknown'
  }
  if (!isPositivePid(input.pid)) {
    return 'unreadable'
  }
  const read = input.readCommandLine ?? ((pid) => readProcessCommandLine(pid, platform))
  let commandLine: string | undefined
  try {
    commandLine = await read(input.pid)
  } catch {
    return 'unreadable'
  }
  if (commandLine === undefined || commandLine.trim().length === 0) {
    return 'unreadable'
  }
  const inspected = inspectPluginDirCommandLine(commandLine)
  if (inspected.uncertain) {
    return 'unknown'
  }
  let matched = false
  let otherDir = false
  for (const dir of inspected.dirs) {
    const absolute = lexicalAbsolutePluginDir(dir, platform)
    if (absolute === null) {
      otherDir = true
      continue
    }
    if (absolute === expected) {
      matched = true
    } else {
      otherDir = true
    }
  }
  if (matched) {
    return 'present'
  }
  if (otherDir) {
    return 'unknown'
  }
  return 'absent'
}
