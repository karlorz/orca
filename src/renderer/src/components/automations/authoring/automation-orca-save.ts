import {
  recordedAutomationRunContext,
  isSameAutomationWorkspace
} from './automation-recorded-target'
import { capturedAutomationOwner } from '../hosts/automation-captured-owner'
import {
  automationChatSupport,
  automationDraftLaunchSetup,
  automationCopyLaunchSetup,
  automationLaunchWorkspace
} from './automation-launch-surface'
import { showAutomationValidationError } from './automation-validation'
import { automationForkLaunchInput } from './automation-fork-launch-input'
import { automationCanonicalLaunchSetup } from '../../../../../shared/automations/launch/automation-canonical-launch-setup'
import { validateAutomationAgentFlags } from '../../../../../shared/automation-model'
import type { AutomationLaunchSetupPatch } from '../../../../../shared/automations/launch/automation-launch-types'
import {
  buildAgentLaunchRouteInput,
  hostCapabilitiesFrom
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { AUTOMATION_AGENT_FLAGS_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { listAutomationsForTarget } from '../hosts/automation-host-client'
import {
  dispatchAutomationReread,
  type AutomationDispatchResult
} from '../hosts/automation-row-action-dispatch'
import { buildDraftPrecheck, buildDraftSchedule, draftEdits } from './automation-draft-model'
import { buildAutomationRunContextForRepo } from './automation-run-context'
import { resolveAutomationSetupDecisionForSave } from './automation-setup-decision'
import { confirmAutomationSaveSetup } from './automation-setup-review'
import {
  createAutomationOnDestination,
  moveAutomationToDestination,
  resolveAutomationEditDestination,
  saveExistingAutomation
} from './automation-orca-save-operations'
import type { AutomationSaveContext } from './automation-save-context'
import { completeAutomationSave } from './automation-save-completion'

function withoutFlagFields<T extends object>(value: T): Omit<T, 'agentFlags' | 'agentProfile'> {
  const { agentFlags: _af, agentProfile: _ap, ...rest } = value as T & {
    agentFlags?: unknown
    agentProfile?: unknown
  }
  return rest
}

function patchForUnsupportedTarget(
  patch: AutomationLaunchSetupPatch
): AutomationLaunchSetupPatch {
  const base = withoutFlagFields(patch)
  return patch.copy ? { ...base, copy: withoutFlagFields(patch.copy) } : base
}

function createInputForUnsupportedTarget(
  input: AutomationCreateInput
): AutomationCreateInput {
  const base = withoutFlagFields(input)
  return input.launchSetupPatch
    ? { ...base, launchSetupPatch: patchForUnsupportedTarget(input.launchSetupPatch) }
    : base
}

function copyWouldDropStoredFlags(
  source: { launchSetupPatch?: AutomationLaunchSetupPatch },
  current: Automation | null
): boolean {
  if (!source.launchSetupPatch?.copy || !current) {
    return false
  }
  const stored = automationCanonicalLaunchSetup(current)
  return Boolean(stored.agentFlags?.trim()) || Boolean(stored.agentProfile)
}

/** Saves an Orca automation, including destination validation and host moves. */
export async function saveOrcaAutomation(
  context: AutomationSaveContext,
  time: { hour: number; minute: number; now: number; surface: 'chat' | 'terminal' }
): Promise<void> {
  const { store, local, setup, destination, destinationForm } = context
  const { projectHostSetups } = store
  const {
    draft,
    editingAutomationId,
    editingRowKey,
    draftAtOpen,
    setEditorNotice,
    setEditorNoticeHost,
    moveCreationKeysRef
  } = local
  const {
    automationHostTarget,
    automationDispatchContext,
    invalidateWrittenHost,
    rowRecoveryHost,
    createDestination
  } = destination
  const { dialogRepos, editHostResolution, automationDialogTarget, editingDestination } =
    destinationForm

  // Fence the destination before hook probes/trust prompts or any other transaction side effect.
  const createCheck = editingAutomationId === null ? createDestination.check(draft.projectId) : null
  if (createCheck && !createCheck.ok) {
    setEditorNotice(createCheck.notice)
    return
  }

  let currentAutomation: Automation | null = null
  if (editingAutomationId !== null) {
    const reread = await dispatchAutomationReread(
      automationDispatchContext,
      { rowKey: editingRowKey ?? '', automationId: editingAutomationId },
      async () =>
        (await listAutomationsForTarget(automationHostTarget ?? { kind: 'local' })).find(
          (automation) => automation.id === editingAutomationId
        ) ?? null
    )
    if (!reread.ok) {
      setEditorNotice(reread.notice)
      return
    }
    currentAutomation = reread.value
    if (!currentAutomation) {
      throw new Error('This automation is no longer available. Refresh and try again.')
    }
  }

  const { edited, scheduleEdited } = draftEdits(draft, draftAtOpen)
  const targetEdited = !currentAutomation || local.targetEdited
  const timezone = currentAutomation?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const { rrule, missedRunGraceMinutes } = buildDraftSchedule(draft, time)
  const precheck = buildDraftPrecheck(draft, draftAtOpen, currentAutomation)
  const recordedContext =
    currentAutomation && editingDestination && isSameAutomationWorkspace(currentAutomation, draft)
      ? recordedAutomationRunContext(
          currentAutomation,
          capturedAutomationOwner(context.list.capturedAutomationOwners, editingRowKey),
          editingDestination.destination
        )
      : null
  const setupResolution =
    editingAutomationId !== null
      ? editHostResolution
      : createCheck
        ? { status: 'ready' as const, ...createCheck.destination }
        : null
  const selectedRepos = dialogRepos.filter((repo) => repo.id === draft.projectId)
  const setupHostId =
    setupResolution?.status === 'ready' && selectedRepos.length === 1
      ? getRepoExecutionHostId(selectedRepos[0])
      : undefined
  const setupProjectHostSetups = setupHostId
    ? projectHostSetups.filter(
        (candidate) => candidate.repoId !== draft.projectId || candidate.hostId === setupHostId
      )
    : projectHostSetups
  let setupDecision =
    !currentAutomation ||
    edited('setupDecision') ||
    // The checkbox shows the setup default, which the unedited draft leaves undefined.
    (edited('workspaceMode') && draft.workspaceMode === 'new_per_run')
      ? resolveAutomationSetupDecisionForSave({
          workspaceMode: draft.workspaceMode,
          repoId: draft.projectId,
          repos: dialogRepos,
          projectHostSetups: setupProjectHostSetups,
          yamlHooks:
            draft.workspaceMode === 'new_per_run'
              ? await setup.loadAutomationYamlHooksForRepo(draft.projectId, setupHostId)
              : null,
          draftSetupDecision: draft.setupDecision
        })
      : currentAutomation.setupDecision
  const { trust, setupTrustHash } = await confirmAutomationSaveSetup(context, {
    // Confirm setup on the base this automation will use.
    prompt:
      setupDecision === 'run' &&
      ((targetEdited && !recordedContext) || edited('setupDecision') || edited('baseBranch')),
    repoId: draft.projectId,
    hostId: setupHostId,
    baseBranch: edited('baseBranch') ? draft.baseBranch : currentAutomation?.baseBranch,
    setupDecision,
    automation: currentAutomation
  })
  if (trust?.decision === 'skip') {
    setupDecision = 'skip'
  }

  const runContext = targetEdited
    ? (recordedContext ??
      buildAutomationRunContextForRepo({
        repoId: draft.projectId,
        repos: dialogRepos,
        projectHostSetups: setupProjectHostSetups
      }))
    : currentAutomation?.runContext
  if (targetEdited && !runContext) {
    showAutomationValidationError(
      local,
      translate(
        'auto.components.automations.AutomationsPage.32534e7c9c',
        'Choose an available workspace before saving.'
      )
    )
    return
  }

  const surface =
    time.surface === 'chat' &&
    draft.surface === undefined &&
    automationChatSupport(
      useAppStore.getState(),
      draft,
      automationLaunchWorkspace(draft, setupResolution ?? undefined)
    ) === false
      ? 'terminal'
      : time.surface
  const launchSetup = automationDraftLaunchSetup(
    {
      launchSetupPatch: draft.launchSetupPatch,
      extraAgentArgs: edited('extraAgentArgs')
        ? draft.extraAgentArgs
        : (currentAutomation?.extraAgentArgs ?? '')
    },
    edited('surface') ? surface : (currentAutomation?.surface ?? surface),
    currentAutomation
  )
  const forkLaunch = automationForkLaunchInput(draft, currentAutomation, edited)
  const effectiveFlagSurface = edited('surface') ? surface : (currentAutomation?.surface ?? surface)
  const flagWorkspace = automationLaunchWorkspace(draft, setupResolution ?? undefined)
  const flagExecutionHostId =
    flagWorkspace.executionHostId ??
    buildAgentLaunchRouteInput(useAppStore.getState(), {
      agent: draft.agentId,
      workspace: flagWorkspace
    }).executionHostId
  const flagHostCapabilities = hostCapabilitiesFrom(readRuntimeStatuses(), flagExecutionHostId)
  const flagTargetSupported =
    effectiveFlagSurface === 'terminal' &&
    isTuiAgent(draft.agentId) &&
    flagHostCapabilities?.includes(AUTOMATION_AGENT_FLAGS_RUNTIME_CAPABILITY) === true
  const draftHasFlagValues = Boolean(draft.agentFlags?.trim()) || Boolean(draft.agentProfile)
  const unsupportedFlagRefusal =
    !flagTargetSupported &&
    (currentAutomation === null
      ? draftHasFlagValues
      : edited('agentFlags') ||
        edited('agentProfile') ||
        ((edited('surface') || edited('agentId')) && draftHasFlagValues))
  const unsupportedCopyLoss =
    !flagTargetSupported &&
    ('launchSetupPatch' in launchSetup) &&
    copyWouldDropStoredFlags({ launchSetupPatch: launchSetup.launchSetupPatch }, currentAutomation)
  if (unsupportedFlagRefusal || unsupportedCopyLoss) {
    showAutomationValidationError(
      local,
      translate(
        'auto.components.automations.AutomationEditorDialog.agentFlagsUnsupportedTarget',
        'Agent flags and profiles apply only to terminal launches on a host that supports agent flags. Clear them or switch to a supported terminal target before saving.'
      )
    )
    return
  }
  const storedSetup = currentAutomation ? automationCanonicalLaunchSetup(currentAutomation) : null
  const storedHasFlags = Boolean(storedSetup?.agentFlags?.trim()) || Boolean(storedSetup?.agentProfile)
  const incomingPatch = 'launchSetupPatch' in launchSetup ? launchSetup.launchSetupPatch : undefined
  const safeLaunchSetup =
    flagTargetSupported || !incomingPatch
      ? launchSetup
      : { ...launchSetup, launchSetupPatch: patchForUnsupportedTarget(incomingPatch) }
  const flagFieldUpdates = flagTargetSupported
    ? {
        ...(edited('agentFlags') || edited('agentId') || !currentAutomation
          ? { agentFlags: forkLaunch.agentFlags }
          : {}),
        ...(edited('agentProfile') || edited('agentId') || !currentAutomation
          ? { agentProfile: forkLaunch.agentProfile }
          : {})
      }
    : {}
  if (Object.hasOwn(flagFieldUpdates, 'agentFlags')) {
    try {
      validateAutomationAgentFlags(forkLaunch.agentFlags ?? undefined)
    } catch (error) {
      showAutomationValidationError(
        local,
        error instanceof Error ? error.message : String(error)
      )
      return
    }
    const effectiveReuseSession =
      edited('reuseSession') || edited('workspaceMode')
        ? draft.workspaceMode === 'existing' && draft.reuseSession
        : currentAutomation
          ? currentAutomation.reuseSession === true
          : draft.workspaceMode === 'existing' && draft.reuseSession
    if (effectiveReuseSession && forkLaunch.agentFlags?.trim()) {
      showAutomationValidationError(
        local,
        translate(
          'auto.components.automations.AutomationEditorDialog.agentFlagsNeedFreshSession',
          'Agent flags require a fresh session for every run. Turn off session reuse or clear the agent flags.'
        )
      )
      return
    }
  }
  const updates: AutomationUpdateInput = {
    ...(edited('name') ? { name: draft.name } : {}),
    ...(edited('prompt') ? { prompt: draft.prompt } : {}),
    ...(edited('precheckCommand') || edited('precheckTimeoutSeconds') ? { precheck } : {}),
    ...(edited('agentId') ? { agentId: draft.agentId } : {}),
    ...(!currentAutomation ||
    draft.launchSetupPatch ||
    edited('surface') ||
    edited('extraAgentArgs')
      ? safeLaunchSetup
      : {}),
    ...flagFieldUpdates,
    ...(targetEdited
      ? {
          runContext,
          projectId: draft.projectId,
          workspaceMode: draft.workspaceMode,
          workspaceId: draft.workspaceId
        }
      : {}),
    ...(edited('baseBranch') ? { baseBranch: draft.baseBranch.trim() || null } : {}),
    ...(trust || edited('setupDecision') || setupDecision !== currentAutomation?.setupDecision
      ? { setupDecision }
      : {}),
    ...(setupTrustHash ? { setupTrustHash } : {}),
    ...(edited('reuseSession') || edited('workspaceMode')
      ? { reuseSession: draft.workspaceMode === 'existing' && draft.reuseSession }
      : {}),
    ...(edited('missedRunGraceMinutes') ? { missedRunGraceMinutes } : {})
  }
  if (!currentAutomation || (scheduleEdited && currentAutomation.rrule !== rrule)) {
    updates.rrule = rrule
    updates.dtstart = time.now
  }
  const rawCreateInput: AutomationCreateInput = automationCopyLaunchSetup(currentAutomation, updates, {
    name: currentAutomation ? currentAutomation.name : draft.name,
    prompt: currentAutomation ? currentAutomation.prompt : draft.prompt,
    precheck: currentAutomation ? currentAutomation.precheck : precheck,
    agentId: currentAutomation ? currentAutomation.agentId : draft.agentId,
    ...safeLaunchSetup,
    ...(flagTargetSupported ? forkLaunch : {}),
    runContext: currentAutomation ? currentAutomation.runContext : runContext,
    projectId: currentAutomation ? currentAutomation.projectId : draft.projectId,
    workspaceMode: currentAutomation ? currentAutomation.workspaceMode : draft.workspaceMode,
    workspaceId: currentAutomation ? currentAutomation.workspaceId : draft.workspaceId,
    baseBranch: currentAutomation ? currentAutomation.baseBranch : draft.baseBranch.trim() || null,
    setupDecision: currentAutomation ? currentAutomation.setupDecision : setupDecision,
    setupTrustHash: 'setupDecision' in updates ? setupTrustHash : currentAutomation?.setupTrustHash,
    reuseSession: currentAutomation
      ? currentAutomation.reuseSession
      : draft.workspaceMode === 'existing' && draft.reuseSession,
    timezone,
    rrule: currentAutomation ? currentAutomation.rrule : rrule,
    dtstart: currentAutomation ? currentAutomation.dtstart : (updates.dtstart ?? time.now),
    missedRunGraceMinutes: currentAutomation
      ? currentAutomation.missedRunGraceMinutes
      : missedRunGraceMinutes,
    ...updates
  })

  const destinationResult = resolveAutomationEditDestination({
    currentAutomation,
    editingAutomationId,
    editingDestination,
    draft,
    targetEdited: local.targetEdited,
    rowKey: editingRowKey,
    automationDialogTarget,
    editHostEntries: destinationForm.editHostEntries,
    rowRecoveryHost
  })
  if (!destinationResult.ok) {
    setEditorNotice(destinationResult.notice)
    return
  }
  const { editDestination, moveTarget } = destinationResult
  const createInput: AutomationCreateInput = flagTargetSupported
    ? rawCreateInput
    : createInputForUnsupportedTarget(rawCreateInput)
  if (!flagTargetSupported) {
    const moveDropsFlags = Boolean(moveTarget) && storedHasFlags
    const finalCopyLoss =
      copyWouldDropStoredFlags(updates, currentAutomation) ||
      copyWouldDropStoredFlags(rawCreateInput, currentAutomation) ||
      copyWouldDropStoredFlags(createInput, currentAutomation)
    if (moveDropsFlags || finalCopyLoss) {
      showAutomationValidationError(
        local,
        translate(
          'auto.components.automations.AutomationEditorDialog.agentFlagsMoveUnsupported',
          'Moving or copying this automation to a chat or unsupported target would drop its saved agent flags. Choose a host that supports agent flags or clear the flags on a supported terminal target first.'
        )
      )
      return
    }
  }

  let saved: AutomationDispatchResult<Automation>
  let originalRemoved = true
  if (moveTarget) {
    const moved = await moveAutomationToDestination(
      {
        automationDispatchContext,
        editingRowKey,
        automationDialogTarget,
        moveCreationKeysRef,
        invalidateWrittenHost
      },
      currentAutomation,
      moveTarget,
      {
        ...createInput,
        dtstart: updates.dtstart ?? currentAutomation?.dtstart ?? createInput.dtstart,
        enabled: currentAutomation?.enabled ?? true,
        sourceContext: currentAutomation?.sourceContext ?? null
      }
    )
    saved = moved.saved
    originalRemoved = moved.originalRemoved
  } else if (editingAutomationId !== null) {
    saved = await saveExistingAutomation(
      context,
      editingAutomationId,
      currentAutomation,
      updates,
      editDestination,
      automationHostTarget,
      editingRowKey
    )
  } else {
    saved = await createAutomationOnDestination(
      createCheck!.destination.authority,
      createInput,
      createCheck!.destination,
      invalidateWrittenHost
    )
  }
  if (!saved.ok) {
    setEditorNotice(saved.notice)
    setEditorNoticeHost(moveTarget?.entry ?? null)
    return
  }
  await completeAutomationSave(context, saved.value, moveTarget, originalRemoved)
}
