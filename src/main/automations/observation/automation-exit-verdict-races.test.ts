import { describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  buildPtyTerminalWaitExitError,
  readProvenTerminalExit
} from '../../runtime/terminal/wait/terminal-wait-results'
import { createRuntimeAutomationRunTerminalObserver } from './runtime-terminal-run-observer'

function run(): AutomationRun {
  return {
    id: 'run',
    automationId: 'automation',
    title: 'Review',
    scheduledFor: 10,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'workspace',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 'tab',
    terminalPaneKey: 'tab:leaf',
    terminalPtyId: 'pty',
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 10,
    dispatchedAt: 10,
    createdAt: 10
  }
}

describe('host automation exit and provider verdict races', () => {
  it.each([0, 9])(
    'keeps provider failure over exit %s while output is still being read',
    async (exitCode) => {
      let finishTail!: (value: { tail: string[] }) => void
      let providerFailed = false
      const tail = new Promise<{ tail: string[] }>((resolve) => {
        finishTail = resolve
      })
      const cause: TerminalExitCause = { kind: 'exited', exitCode }
      const readTerminal = vi.fn(() => tail)
      const observer = createRuntimeAutomationRunTerminalObserver(
        {
          getTerminalHandleForPaneKey: () => 'handle',
          canOpenRunTerminals: () => true,
          waitForTerminal: async () => {
            throw buildPtyTerminalWaitExitError({
              connected: false,
              lastExitCode: exitCode,
              lastExitCause: cause
            })
          },
          readTerminal
        },
        {
          getAgentStatusRowsForPane: () => [],
          getAcceptedReply: () => undefined,
          subscribeStatusChanges: () => () => {},
          agentCommandsForRun: () => ['grok'],
          readCompletion: () =>
            providerFailed ? { status: 'dispatch_failed', error: 'Provider refused' } : undefined
        }
      )
      const completion = observer.observeCompletion('handle', {
        run: run(),
        signal: new AbortController().signal
      })
      await vi.waitFor(() => expect(readTerminal).toHaveBeenCalledOnce())
      providerFailed = true
      finishTail({ tail: ['Final provider refusal'] })
      await expect(completion).resolves.toMatchObject({
        status: 'dispatch_failed',
        error: 'Provider refused',
        outputSnapshot: { content: 'Final provider refusal' }
      })
    }
  )

  it('keeps a proven nonzero exit over an earlier done turn', async () => {
    const cause: TerminalExitCause = { kind: 'exited', exitCode: 9 }
    const observer = createRuntimeAutomationRunTerminalObserver(
      {
        getTerminalHandleForPaneKey: () => 'handle',
        canOpenRunTerminals: () => true,
        waitForTerminal: async () => {
          throw buildPtyTerminalWaitExitError({
            connected: false,
            lastExitCode: 9,
            lastExitCause: cause
          })
        },
        readTerminal: async () => ({ tail: ['Process failed'] })
      },
      {
        getAgentStatusRowsForPane: () => [{ state: 'done', stateStartedAt: 20 }],
        getAcceptedReply: () => undefined,
        subscribeStatusChanges: () => () => {},
        agentCommandsForRun: () => ['grok']
      }
    )
    await expect(
      observer.observeCompletion('handle', { run: run(), signal: new AbortController().signal })
    ).resolves.toMatchObject({
      status: 'dispatch_failed',
      error: 'Agent process exited with code 9.'
    })
  })

  it.each(['host_lost', 'stop_unverified'] as const)(
    'does not treat %s as proof of a process exit',
    (reason) => {
      const error = buildPtyTerminalWaitExitError({
        connected: false,
        lastExitCode: -1,
        lastExitCause: { kind: 'unknown', reason }
      })
      expect(readProvenTerminalExit(error)).toBeNull()
    }
  )
})
