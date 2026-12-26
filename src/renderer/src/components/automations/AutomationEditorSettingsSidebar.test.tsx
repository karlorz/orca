// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { AGENT_CATALOG } from '@/lib/agent-catalog/agent-catalog'
import type { AutomationDraft } from './authoring/AutomationEditorDialog'
import { AutomationEditorSettingsSidebar } from './authoring/AutomationEditorSettingsSidebar'

// Why: only the Agent field is under test; the sibling fields own their own coverage.
vi.mock('./authoring/AutomationProjectCombobox', () => ({ default: () => null }))
vi.mock('./authoring/AutomationWorkspaceField', () => ({ AutomationWorkspaceField: () => null }))
vi.mock('./authoring/AutomationSessionField', () => ({ AutomationSessionField: () => null }))
vi.mock('./authoring/AutomationSchedulePicker', () => ({ AutomationSchedulePicker: () => null }))
vi.mock('./authoring/AutomationMissedRunGraceField', () => ({
  AutomationMissedRunGraceField: () => null
}))
vi.mock('./authoring/AutomationPrecheckFields', () => ({ AutomationPrecheckFields: () => null }))
vi.mock('./authoring/AutomationSetupDecisionField', () => ({
  AutomationSetupDecisionField: () => null
}))
vi.mock('./authoring/AutomationDestinationField', () => ({
  AutomationDestinationField: () => null
}))
vi.mock('./authoring/AutomationExtraAgentArgsField', () => ({
  AutomationExtraAgentArgsField: () => null
}))
vi.mock('@/lib/agent-session/launch/inventory/useDetectedAgents', () => ({
  useDetectedAgents: () => ({
    detectedIds: ['codex', 'claude', 'grok'],
    isLoading: false,
    detectionFailed: false,
    isRefreshing: false,
    needsServerUpdate: false,
    refresh: async () => []
  })
}))

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => {
  const detection = {
    detectedIds: ['codex', 'claude', 'grok'],
    isLoading: false,
    detectionFailed: false,
    isRefreshing: false,
    needsServerUpdate: false,
    refresh: async () => []
  }
  return {
    useAgentMenuObservation: () => ({
      model: {
        state: 'settled' as const,
        rows: [
          { kind: 'cli' as const, agent: 'codex' as const },
          { kind: 'cli' as const, agent: 'claude' as const },
          { kind: 'cli' as const, agent: 'grok' as const }
        ],
        detection
      }
    }),
    useNewTabAgentMenuRows: () => ({
      state: 'settled' as const,
      rows: [],
      detection
    })
  }
})

const DRAFT: AutomationDraft = {
  name: '',
  prompt: '',
  agentId: 'codex',
  bot: null,
  model: '',
  agentFlags: '',
  extraAgentArgs: '',
  projectId: '',
  workspaceMode: 'existing',
  workspaceId: '',
  baseBranch: '',
  reuseSession: false,
  precheckCommand: '',
  precheckTimeoutSeconds: '30',
  preset: 'weekly',
  time: '09:15',
  dayOfWeek: '5',
  customSchedule: '',
  missedRunGraceMinutes: '720',
  savedSchedule: null,
  scheduleWarning: null
}

function renderSidebar(onDraftChange: (updater: (d: AutomationDraft) => AutomationDraft) => void) {
  return render(
    <AutomationEditorSettingsSidebar
      repos={[]}
      projectHostSetups={[]}
      automationYamlHooksByRepoKey={{}}
      getAutomationHooksCacheKey={(repoId) => repoId}
      repoMap={new Map()}
      worktrees={[]}
      settings={null}
      attempted={false}
      workspaceInvalid={false}
      draft={DRAFT}
      visibleAgents={AGENT_CATALOG}
      pickerTriggerClassName=""
      surface="terminal"
      chatSupported={false}
      bots={[]}
      isEditing={false}
      onClose={vi.fn()}
      onProjectChange={vi.fn()}
      onDraftChange={onDraftChange}
      onSetupDecisionTouched={vi.fn()}
    />
  )
}

afterEach(cleanup)

describe('AutomationEditorSettingsSidebar agent picker', () => {
  it('offers agents only, never Blank Terminal', async () => {
    const onDraftChange = vi.fn()
    renderSidebar(onDraftChange)
    await act(async () => {
      await import('@/components/agent/AgentLaunchPickerPopupBody')
    })

    await userEvent.click(screen.getByRole('button', { name: 'Select agent, Codex' }))

    expect(screen.queryByRole('menuitem', { name: 'Blank Terminal' })).toBeNull()
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Claude$/ }))
    expect(onDraftChange).toHaveBeenCalledTimes(1)
    const updater = onDraftChange.mock.calls[0][0]
    expect(updater(DRAFT).agentId).toBe('claude')
  })
  it('clears Grok-only profiles and unsupported effort through the actual agent picker', async () => {
    const onDraftChange = vi.fn()
    renderSidebar(onDraftChange)
    await act(async () => {
      await import('@/components/agent/AgentLaunchPickerPopupBody')
    })
    await userEvent.click(screen.getByRole('button', { name: 'Select agent, Codex' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Claude$/ }))
    const updater = onDraftChange.mock.calls[0][0]
    expect(
      updater({
        ...DRAFT,
        agentId: 'grok',
        model: 'haiku',
        agentProfile: 'minimal',
        reasoningEffort: 'max'
      })
    ).toMatchObject({
      agentId: 'claude',
      agentProfile: null,
      reasoningEffort: ''
    })
  })
})
