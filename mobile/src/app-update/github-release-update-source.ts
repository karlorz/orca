import * as z from 'zod'
import { compareAppVersions } from '../../../src/shared/app-lifecycle/identity/app-version'
import type { AppUpdateCheckResult, AppUpdateSource } from './app-update-source'
import { isNewerReleaseVersion } from './app-update-source'
import {
  DEFAULT_MOBILE_UPDATE_REPO,
  mobileUpdateReleasesPage,
  mobileUpdateRepoApi
} from './update-repo'

export const MOBILE_ANDROID_RELEASE_REPO_API = mobileUpdateRepoApi(DEFAULT_MOBILE_UPDATE_REPO)
export const MOBILE_ANDROID_RELEASES_PAGE = mobileUpdateReleasesPage(DEFAULT_MOBILE_UPDATE_REPO)
const MOBILE_ANDROID_TAG_VERSION = /^(\d+\.\d+\.\d+)(?:-\d+)?$/
// Use tag refs: newest-first release/Atom windows can fill with desktop releases and hide mobile updates; Android releases all carry prerelease flag.
/** dev.orca.app releases: Google's Play-signed universal APK. */
export const ANDROID_RELEASE_TAG_PREFIX = 'android-v'
/** com.stably.orca.mobile releases, signed with the Expo debug key. */
export const RETIRED_ANDROID_RELEASE_TAG_PREFIX = 'mobile-android-v'
// Probe bounded older candidates: workflow tags before APK build, so failed build can leave unpublished tag.
const MAX_RELEASE_PROBES = 3

/** Train X.Y.Z from a fork suffix tag or a bare upstream-style tag; rejects -rc.N. */
export function mobileAndroidTrainVersion(tagVersion: string): string | null {
  return tagVersion.match(MOBILE_ANDROID_TAG_VERSION)?.[1] ?? null
}

/** True when the candidate tag's train is newer than the installed expo.version train. */
export function isNewerMobileAndroidRelease(candidate: string, installed: string): boolean {
  const candidateTrain = mobileAndroidTrainVersion(candidate)
  const installedTrain = mobileAndroidTrainVersion(installed)
  return (
    candidateTrain !== null &&
    installedTrain !== null &&
    isNewerReleaseVersion(candidateTrain, installedTrain)
  )
}

type Fetch = typeof fetch

const tagRefsSchema = z.array(z.looseObject({ ref: z.string() }))
const installableReleaseSchema = z.looseObject({
  draft: z.literal(false),
  html_url: z.string(),
  assets: z.array(z.looseObject({ name: z.string(), browser_download_url: z.string().optional() }))
})

export type InstallableRelease = {
  readonly version: string
  readonly pageUrl: string
  readonly apkUrl: string | null
}

/** Versions named by the tag refs GitHub returns for the prefix. */
export function parseTagVersions(refs: unknown, tagPrefix: string): string[] {
  const prefix = `refs/tags/${tagPrefix}`
  return tagRefsSchema
    .parse(refs)
    .filter(({ ref }) => ref.startsWith(prefix))
    .map(({ ref }) => ref.slice(prefix.length))
}

export function parseMobileAndroidTagVersions(refs: unknown): string[] {
  return parseTagVersions(refs, RETIRED_ANDROID_RELEASE_TAG_PREFIX)
}

function installableRelease(version: string, release: unknown): InstallableRelease | null {
  const parsed = installableReleaseSchema.safeParse(release)
  const apk = parsed.success
    ? parsed.data.assets.find((asset) => asset.name.endsWith('.apk'))
    : null
  return parsed.success && apk
    ? { version, pageUrl: parsed.data.html_url, apkUrl: apk.browser_download_url ?? null }
    : null
}

/** The newest published release under the tag prefix that carries an APK, or null. */
export async function findNewestInstallableRelease(
  fetchImpl: Fetch,
  tagPrefix: string,
  signal: AbortSignal,
  isCandidate: (version: string) => boolean = () => true,
  repo = DEFAULT_MOBILE_UPDATE_REPO
): Promise<InstallableRelease | null> {
  const refsReply = await fetchImpl(
    `${mobileUpdateRepoApi(repo)}/git/matching-refs/tags/${tagPrefix}`,
    { signal }
  )
  if (!refsReply.ok) {
    throw new Error(`tag refs HTTP ${refsReply.status}`)
  }
  const candidates = parseTagVersions(await refsReply.json(), tagPrefix)
    .filter(isCandidate)
    .sort((left, right) => compareAppVersions(right, left))
    .slice(0, MAX_RELEASE_PROBES)
  for (const version of candidates) {
    const releaseReply = await fetchImpl(
      `${mobileUpdateRepoApi(repo)}/releases/tags/${encodeURIComponent(`${tagPrefix}${version}`)}`,
      { signal }
    )
    if (releaseReply.status === 404) {
      continue
    }
    if (!releaseReply.ok) {
      throw new Error(`release HTTP ${releaseReply.status}`)
    }
    const release = installableRelease(version, await releaseReply.json())
    if (release) {
      return release
    }
  }
  return null
}

export function installableReleaseUrl(release: unknown): string | null {
  return installableRelease('', release)?.pageUrl ?? null
}

export function createGithubReleaseUpdateSource(
  fetchImpl: Fetch,
  resolveRepo: () => string | Promise<string> = () => DEFAULT_MOBILE_UPDATE_REPO
): AppUpdateSource {
  return {
    async check(installedVersion, signal): Promise<AppUpdateCheckResult> {
      const release = await findNewestInstallableRelease(
        fetchImpl,
        RETIRED_ANDROID_RELEASE_TAG_PREFIX,
        signal,
        (version) => isNewerMobileAndroidRelease(version, installedVersion),
        await resolveRepo()
      )
      return release
        ? {
            kind: 'available',
            version: mobileAndroidTrainVersion(release.version) ?? release.version,
            url: release.pageUrl
          }
        : { kind: 'current' }
    }
  }
}
