import { describe, expect, it } from 'vitest'
import {
  inspectPluginDirCommandLine,
  lexicalAbsolutePluginDir,
  observeKeptVisualsPluginDir,
  pluginDirPathsMatch,
  pluginDirsFromCommandLine
} from './acp-kept-visuals-plugin-dir'

const VISUALS = '/tmp/orca-test-native-chat-visuals'
const INSTALLED = '/Applications/Orca.app/Contents/Resources/native-chat-visuals'
const PID = 4242

describe('pluginDirsFromCommandLine', () => {
  it('takes exactly one NUL argv operand after --plugin-dir', () => {
    expect(
      pluginDirsFromCommandLine(['--plugin-dir', '/tmp/a', 'extra', 'stdio'].join('\0'))
    ).toEqual(['/tmp/a'])
  })

  it('keeps an interior empty NUL operand and does not strip quoted NUL paths', () => {
    expect(
      pluginDirsFromCommandLine(['--plugin-dir', '', '--plugin-dir', VISUALS].join('\0'))
    ).toEqual([VISUALS])
    expect(
      inspectPluginDirCommandLine(['--plugin-dir', '', '--plugin-dir', VISUALS].join('\0'))
        .uncertain
    ).toBe(true)
    expect(
      pluginDirsFromCommandLine(['--plugin-dir', '"/tmp/orca-test-native-chat-visuals"'].join('\0'))
    ).toEqual(['"/tmp/orca-test-native-chat-visuals"'])
  })

  it('reads repeated flags and equals form on NUL argv', () => {
    expect(
      pluginDirsFromCommandLine(
        ['grok', 'agent', '--plugin-dir', '/tmp/other', '--plugin-dir', VISUALS, 'stdio'].join('\0')
      )
    ).toEqual(['/tmp/other', VISUALS])
    expect(
      pluginDirsFromCommandLine(['grok', `--plugin-dir=${VISUALS}`, 'stdio'].join('\0'))
    ).toEqual([VISUALS])
  })

  it('does not treat a flag-like substring inside another token as --plugin-dir', () => {
    expect(
      pluginDirsFromCommandLine(['grok', 'ENV=--plugin-dir', VISUALS, 'stdio'].join('\0'))
    ).toEqual([])
    expect(pluginDirsFromCommandLine('grok ENV=--plugin-dir /tmp/a stdio')).toEqual([])
  })

  it('returns no dirs for empty command lines and dangling flags', () => {
    expect(pluginDirsFromCommandLine('')).toEqual([])
    expect(pluginDirsFromCommandLine('   ')).toEqual([])
    expect(pluginDirsFromCommandLine(['grok', 'agent', '--plugin-dir'].join('\0'))).toEqual([])
    expect(inspectPluginDirCommandLine(['--plugin-dir'].join('\0')).uncertain).toBe(true)
    expect(pluginDirsFromCommandLine('grok --plugin-dir')).toEqual([])
  })
})

describe('observeKeptVisualsPluginDir', () => {
  it('reports present for NUL argv and for ps with a proven stdio boundary', async () => {
    const nulPresent = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () =>
        ['grok', 'agent', '--always-approve', '--plugin-dir', VISUALS, 'stdio'].join('\0')
    })
    expect(nulPresent).toBe('present')

    const installed = await observeKeptVisualsPluginDir({
      pluginDir: INSTALLED,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => `grok --plugin-dir ${INSTALLED} stdio`
    })
    expect(installed).toBe('present')

    const quoted = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => `grok --plugin-dir "${VISUALS}" stdio`
    })
    expect(quoted).toBe('present')
  })

  it('does not treat expected-prefix-plus-space as present on either ps form', async () => {
    const equalsPrefix = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => `grok --plugin-dir=${VISUALS} extra stdio`
    })
    expect(equalsPrefix).toBe('unknown')

    const separatePrefix = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => `grok --plugin-dir ${VISUALS} extra stdio`
    })
    expect(separatePrefix).toBe('unknown')
  })

  it('reports absent only when a certain parse has no plugin-dir operand', async () => {
    const absent = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => ['grok', 'agent', '--always-approve', 'stdio'].join('\0')
    })
    expect(absent).toBe('absent')
  })

  it('reports unknown for dangling NUL flag, empty operand, quoted path, and other dir', async () => {
    const dangling = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => ['--plugin-dir'].join('\0')
    })
    expect(dangling).toBe('unknown')

    const emptyOperand = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => ['--plugin-dir', '', '--plugin-dir', VISUALS].join('\0')
    })
    expect(emptyOperand).toBe('unknown')

    const quotedLiteral = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () =>
        ['--plugin-dir', '"/tmp/orca-test-native-chat-visuals"'].join('\0')
    })
    expect(quotedLiteral).toBe('unknown')

    const optionOperand = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => ['--plugin-dir', '--plugin-dir', VISUALS].join('\0')
    })
    expect(optionOperand).toBe('unknown')

    const otherDir = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => ['grok', '--plugin-dir', '/tmp/other-plugin'].join('\0')
    })
    expect(otherDir).toBe('unknown')
  })

  it('reports unreadable for bad pids and empty reads', async () => {
    const whitespace = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => '   \n'
    })
    expect(whitespace).toBe('unreadable')

    const badPid = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: 0,
      platform: 'darwin',
      readCommandLine: async () => {
        throw new Error('must not read')
      }
    })
    expect(badPid).toBe('unreadable')

    const gone = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: null,
      platform: 'darwin',
      readCommandLine: async () => {
        throw new Error('must not read')
      }
    })
    expect(gone).toBe('unreadable')

    const unread = await observeKeptVisualsPluginDir({
      pluginDir: VISUALS,
      pid: PID,
      platform: 'darwin',
      readCommandLine: async () => undefined
    })
    expect(unread).toBe('unreadable')
  })
})

describe('pluginDirPathsMatch', () => {
  it('matches lexically normalized absolute paths and rejects relatives', () => {
    expect(
      pluginDirPathsMatch('/tmp/foo/../orca-test-native-chat-visuals', VISUALS, 'darwin')
    ).toBe(true)
    expect(pluginDirPathsMatch('C:\\Foo\\Bar', 'c:\\foo\\bar', 'win32')).toBe(true)
    expect(pluginDirPathsMatch('relative/visuals', VISUALS, 'darwin')).toBe(false)
    expect(lexicalAbsolutePluginDir('native-chat-visuals', 'darwin')).toBeNull()
  })
})
