import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { startOrcad } from './orcad-entry'
import type * as OrcadHostAdapters from './orcad-host-adapters'

const INSTALL_VERSION = 'orcad-entry-installed'

const { startBackendCore, seenVersion } = vi.hoisted(() => ({
  seenVersion: { current: '' },
  startBackendCore: vi.fn()
}))

vi.mock('../../backend/core-runtime', () => ({ startBackendCore }))

vi.mock('./orcad-host-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof OrcadHostAdapters>()
  return {
    ...actual,
    installOrcadHostAdapters: async () => {
      await Promise.resolve()
      const current = getAppEnvironment()
      setAppEnvironment({ ...current, getVersion: () => INSTALL_VERSION })
    }
  }
})

describe('startOrcad AppEnvironment install order', () => {
  let previousUserDataPath: string | undefined
  let previousEnvironment: AppEnvironment

  beforeEach(() => {
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    previousEnvironment = getAppEnvironment()
    seenVersion.current = ''
    startBackendCore.mockReset()
    startBackendCore.mockImplementation(async () => {
      seenVersion.current = getAppEnvironment().getVersion()
      throw new Error('backend-not-started')
    })
  })

  afterEach(() => {
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    setAppEnvironment(previousEnvironment)
  })

  it('installs AppEnvironment before startBackendCore, so a replacement env is visible to core', async () => {
    await expect(startOrcad()).rejects.toThrow('backend-not-started')
    expect(seenVersion.current).toBe(INSTALL_VERSION)
    expect(startBackendCore).toHaveBeenCalledTimes(1)
  })
})
