// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../../../shared/automations-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AutomationRunDetailsPage } from './runs/AutomationRunDetailsPage'
import type { AutomationRunViewState } from './runs/automation-run-view-state'

const viewStateMock = vi.hoisted(() => ({ current: null as AutomationRunViewState | null }))

vi.mock('./runs/use-full-automation-run', () => ({
  useFullAutomationRun: (run: AutomationRun) => ({ run, loading: false, notice: null })
}))

// These fixtures exercise markdown without rendering diagrams.
const boundaryMocks = vi.hoisted(() => ({
  mermaid: vi.fn(() => {
    throw new Error('These fixtures must not render Mermaid diagrams')
  })
}))

vi.mock('@/components/comment-markdown/CommentMermaidBlock', () => ({
  default: boundaryMocks.mermaid
}))

const run: AutomationRun = {
  id: 'run-1',
  automationId: 'automation-1',
  title: 'Run 1',
  scheduledFor: 1,
  status: 'skipped_precheck',
  trigger: 'scheduled',
  workspaceId: 'wt-1',
  sessionKind: 'terminal',
  chatSessionId: null,
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: 'Precheck exited with code 1.',
  startedAt: 1,
  dispatchedAt: null,
  createdAt: 1
}

function renderPage(viewState: AutomationRunViewState): void {
  viewStateMock.current = viewState
  render(
    <TooltipProvider>
      <AutomationRunDetailsPage
        automation={null}
        run={run}
        linkTarget={null}
        relativeNow={1}
        nav={null}
        runs={[run]}
        history={{
          automationId: run.automationId,
          rowKey: null,
          ownerKey: null,
          authority: null,
          navigation: null,
          reloadToken: 0,
          runs: [run],
          notice: null
        }}
        hostLabel="This Mac"
        workspaceName={viewState.canOpen ? viewState.actionLabel : null}
        workspaceActionLabel={viewState.canOpen ? viewState.actionLabel : null}
        canRerun={false}
        isRerunPending={false}
        back={{ label: 'Back', onBack: vi.fn() }}
        onRerun={() => {}}
        onOpenWorkspace={() => {}}
        onReviewSetup={() => {}}
        onSelectRun={() => {}}
      />
    </TooltipProvider>
  )
}

describe('AutomationRunDetailsPage', () => {
  afterEach(() => {
    viewStateMock.current = null
    cleanup()
    try {
      expect(boundaryMocks.mermaid).not.toHaveBeenCalled()
    } finally {
      boundaryMocks.mermaid.mockClear()
    }
  })

  it('enables the open action when the supplied view state allows it', () => {
    renderPage({
      availability: 'terminal',
      actionLabel: 'View run',
      statusLabel: 'Run is open',
      canOpen: true
    })
    expect(screen.getByRole('button', { name: 'View run' })).toBeEnabled()
  })

  it('hides the open action when the supplied view state disallows it', () => {
    renderPage({
      availability: 'metadata',
      actionLabel: 'View run',
      statusLabel: 'Workspace no longer available',
      canOpen: false
    })
    expect(screen.queryByRole('button', { name: 'View run' })).not.toBeInTheDocument()
    expect(screen.getByText('Precheck exited with code 1.')).toBeInTheDocument()
  })
})
