import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspectWorkerTerminal } from './observation/worker-observation'
import { createWorkerReleaseFixture } from './release/worker-release.test-fixture'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { registerBoundPty } from '../../../../terminal/layout/bind-first-pane.test-fixture'

{
  const PTY_ID = 'pty-worker'
  const INCARNATION_ID = '11111111-1111-4111-8111-111111111111'
  const REPLACEMENT_ID = '22222222-2222-4222-8222-222222222222'
  const LEAF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

  describe('worker release through runtime incarnation recovery', () => {
    const fixtures: ReturnType<typeof createWorkerReleaseFixture>[] = []
    afterEach(() => {
      for (const fixture of fixtures.splice(0)) {
        fixture.runtime.stopOrchestrationFederationRelay()
        fixture.db.close()
      }
    })

    it.each(['release', 'stop', 'read', 'replacement', 'disconnected'] as const)(
      '%s uses runtime identity and close paths',
      async (scenario) => {
        const harness = createWorkerReleaseFixture(partialRuntimeStore())
        fixtures.push(harness)
        const { dispatchId } =
          scenario === 'stop' ? await harness.startWorker() : await harness.startSettledWorker()
        const runtime = harness.runtime
        vi.mocked(runtime.showTerminal).mockRestore()
        vi.mocked(runtime.getTerminalPaneKey).mockRestore()
        vi.mocked(runtime.getTerminalProcessIncarnation).mockRestore()
        vi.mocked(runtime.getOrchestrationDispatchAuthority).mockRestore()
        vi.mocked(runtime.readTerminal).mockRestore()
        vi.mocked(runtime.closeTerminal).mockRestore()
        const kill = vi.fn(() => true)
        runtime.setPtyController({
          write: () => true,
          kill,
          getForegroundProcess: async () => null
        })
        registerBoundPty(runtime, PTY_ID, 'repo::worktree', null, {
          tabId: 'tab_worker',
          leafId: LEAF_ID,
          incarnationId: scenario === 'replacement' ? REPLACEMENT_ID : INCARNATION_ID
        })
        await expect(runtime.showTerminal('term_worker')).rejects.toThrow()
        if (scenario === 'disconnected') {
          vi.spyOn(runtime, 'getTerminalLivenessVerdict').mockReturnValue({
            status: 'unverifiable',
            reason: 'transport unavailable'
          })
          const observed = await inspectWorkerTerminal(runtime, harness.db, dispatchId)
          expect(observed).toMatchObject({ exact: true, status: 'unverifiable' })
          expect(kill).not.toHaveBeenCalled()
          return
        }
        if (scenario === 'stop') {
          const receipt = await harness.call('orchestration.workerStop', { dispatch: dispatchId })
          expect(receipt).toMatchObject({
            state: 'stopped',
            processAction: 'closed_agent_terminal'
          })
          expect(kill).toHaveBeenCalledExactlyOnceWith(PTY_ID, {
            expectedIncarnationId: INCARNATION_ID
          })
          return
        }
        if (scenario === 'read') {
          const readTerminal = vi.spyOn(runtime, 'readTerminal')
          const output = await harness.call('orchestration.workerRead', { dispatch: dispatchId })
          // Pin reads to the reminted handle that resolves the recorded pane/incarnation; the stale durable handle cannot.
          const [[readHandle]] = readTerminal.mock.calls
          expect(runtime.getTerminalPaneKey(readHandle)).toBe(makePaneKey('tab_worker', LEAF_ID))
          expect(runtime.getTerminalProcessIncarnation(readHandle)).toBe(
            `${PTY_ID}:${INCARNATION_ID}`
          )
          expect(output).toMatchObject({
            source: 'terminal',
            fallbackReason: 'session_not_reported'
          })
          expect(kill).not.toHaveBeenCalled()
          return
        }
        const receipt = await harness.call('orchestration.workerRelease', { dispatch: dispatchId })
        if (scenario === 'replacement') {
          expect(receipt).toMatchObject({ state: 'release_unknown', processAction: 'none' })
          expect(kill).not.toHaveBeenCalled()
          return
        }
        expect(receipt).toMatchObject({ state: 'released', processAction: 'closed_agent_terminal' })
        expect(kill).toHaveBeenCalledExactlyOnceWith(PTY_ID, {
          expectedIncarnationId: INCARNATION_ID
        })
        expect(harness.db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
          ownership_state: 'released',
          release_state: 'released'
        })
      }
    )
  })
}
