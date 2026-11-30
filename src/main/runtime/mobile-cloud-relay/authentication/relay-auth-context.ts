import type { OrcaCloudAuthConfig } from '../../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { readActiveOrcaProfile } from '../../../orca-profiles/active-profile-reader'
import {
  forceRefreshOrcaCloudSession,
  readFreshOrcaCloudSession
} from '../../../orca-profiles/cloud-session/profile-cloud-session-refresh'
import { readOrcaCloudSession } from '../../../orca-profiles/cloud-session/profile-cloud-session-store'
import { relayAuthConfigAt } from '../session-lifecycle/relay-renewal-origin'
import type { RelayAuthContext } from './relay-auth-identity'

export type ReadRelayAuthContextOptions = {
  forceRefresh?: boolean
  authOrigin?: string
}

export async function readRelayAuthContext(
  authConfig: OrcaCloudAuthConfig,
  userDataPath: string,
  options?: ReadRelayAuthContextOptions
): Promise<RelayAuthContext | null> {
  const active = await readActiveOrcaProfile(userDataPath)
  if (!active?.profile.cloud) {
    return null
  }
  const config = options?.authOrigin
    ? relayAuthConfigAt(authConfig, options.authOrigin)
    : authConfig
  let session
  if (options?.forceRefresh) {
    const stored = readOrcaCloudSession(active.profile.id, userDataPath)
    if (stored.status !== 'found') {
      return null
    }
    session = await forceRefreshOrcaCloudSession(config, active, userDataPath, stored.session)
  } else {
    session = await readFreshOrcaCloudSession(config, active, userDataPath)
  }
  if (session.status !== 'found') {
    return null
  }
  // Refresh/org selection can change linkage; derive identity from post-refresh profile state.
  const refreshed = await readActiveOrcaProfile(userDataPath)
  const cloud = refreshed?.profile.cloud
  if (!cloud || refreshed.profile.id !== active.profile.id) {
    return null
  }
  return {
    identity: {
      userId: cloud.userId,
      profileId: cloud.cloudProfileId,
      organizationId: cloud.activeOrgId ?? ''
    },
    accessToken: session.session.accessToken,
    relayEntitled: session.session.capabilities.flags['relay.use'] === true
  }
}
