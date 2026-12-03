import { net } from 'electron'
import { parse } from 'yaml'
import { readManifestDaemonProtocolVersion } from '../../../shared/updater/daemon-protocol-downgrade'
import { WINDOWS_ARM64_UPDATE_CHANNEL } from '../../../shared/updater/release-channel'
import { isWindowsArm64 } from '../../windows-arm64'
import { STABLYAI_RELEASE_FEED, type ReleaseFeedConfig } from '../../updater-release-feeds'

export const FETCH_TIMEOUT_MS = 5000

export function getReleaseDownloadUrl(tag: string): string {
  return getReleaseDownloadUrlForFeed(STABLYAI_RELEASE_FEED, tag)
}

export function getReleaseDownloadUrlForFeed(feed: ReleaseFeedConfig, tag: string): string {
  return `${feed.releaseDownloadBase}/${encodeURIComponent(tag)}`
}

function getPlatformManifestName(): string {
  if (process.platform === 'darwin') {
    return 'latest-mac.yml'
  }
  if (process.platform === 'linux') {
    // Match electron-updater getChannelFilePrefix(): non-x64 Linux appends -${arch}.
    return process.arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${process.arch}.yml`
  }
  if (isWindowsArm64()) {
    return `${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`
  }
  return 'latest.yml'
}

function getReleaseManifestUrl(tag: string, feed: ReleaseFeedConfig): string {
  return `${getReleaseDownloadUrlForFeed(feed, tag)}/${getPlatformManifestName()}`
}

function getReleaseAssetUrl(tag: string, assetName: string, feed: ReleaseFeedConfig): string {
  return `${getReleaseDownloadUrlForFeed(feed, tag)}/${encodeURIComponent(assetName)}`
}

function isManifestObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readManifest(manifestText: string): {
  names: string[]
  manifestVersion: string | null
  daemonProtocolVersion: number | null
} {
  const parsed: unknown = parse(manifestText)
  const manifest = isManifestObject(parsed) ? parsed : {}
  const names = new Set<string>()
  for (const file of Array.isArray(manifest.files) ? manifest.files : []) {
    if (!isManifestObject(file)) {
      continue
    }
    const value = typeof file.url === 'string' ? file.url : file.path
    if (typeof value === 'string' && value.trim()) {
      names.add(value.trim())
    }
  }
  if (typeof manifest.path === 'string' && manifest.path.trim()) {
    names.add(manifest.path.trim())
  }
  return {
    names: [...names],
    manifestVersion: typeof manifest.version === 'string' ? manifest.version.trim() || null : null,
    daemonProtocolVersion: readManifestDaemonProtocolVersion(manifest)
  }
}

export type ReleaseReadiness = 'ready' | 'not-ready' | 'unavailable'

export type PlatformManifestStatus = {
  readiness: ReleaseReadiness
  daemonProtocolVersion: number | null
}

type ReleaseHeadResponse = { statusCode: number; redirectUrl?: string }

export function requestReleaseHead(
  assetUrl: string,
  redirect: 'manual' | 'follow' = 'manual'
): Promise<ReleaseHeadResponse | null> {
  return new Promise((resolve) => {
    const request = net.request({ method: 'HEAD', url: assetUrl, redirect })
    let settled = false
    const settle = (response: ReleaseHeadResponse | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      resolve(response)
    }
    const timeout = setTimeout(() => {
      try {
        request.abort()
      } catch {
        // The request may already have been cancelled by Electron.
      }
      settle(null)
    }, FETCH_TIMEOUT_MS)

    if (redirect === 'manual') {
      request.on('redirect', (statusCode, _method, redirectUrl) => {
        // GitHub's redirect proves existence without fetching the signed storage URL.
        settle({ statusCode, redirectUrl })
      })
    }
    request.on('response', (response) => {
      settle({ statusCode: response.statusCode })
      // Release the unread response: a later loader error (e.g. a proxy 407's tunnel failure) would be unhandled on it.
      request.abort()
    })
    request.on('error', () => settle(null))
    try {
      request.end()
    } catch {
      settle(null)
    }
  })
}

async function getReleaseAssetReadiness(
  tag: string,
  assetName: string,
  feed: ReleaseFeedConfig
): Promise<ReleaseReadiness> {
  const isRelativeAsset = !/^https?:\/\//i.test(assetName)
  const isGitHubReleaseAsset =
    process.platform === 'win32' &&
    (isRelativeAsset ||
      /^https:\/\/github\.com\/(?:stablyai|karlorz)\/orca\/releases\/download\//i.test(assetName))
  const assetUrl = isRelativeAsset
    ? getReleaseAssetUrl(tag, assetName.split('/').findLast(Boolean) ?? assetName, feed)
    : assetName
  // Why: net.fetch HEAD leaves its response without an error listener, so a proxy 407 would crash main.
  const response = await requestReleaseHead(assetUrl, isGitHubReleaseAsset ? 'manual' : 'follow')
  if (!response) {
    return 'unavailable'
  }
  const ready =
    response.redirectUrl !== undefined
      ? response.statusCode >= 300 && response.statusCode < 400
      : response.statusCode >= 200 && response.statusCode < 300
  return response.statusCode === 404 ? 'not-ready' : ready ? 'ready' : 'unavailable'
}

export type ManifestReadinessResult = {
  readiness: ReleaseReadiness
  manifestVersion?: string | null
  daemonProtocolVersion?: number | null
}

export async function getPlatformManifestStatus(tag: string): Promise<PlatformManifestStatus> {
  const result = await readPlatformManifestReadiness(tag)
  return {
    readiness: result.readiness,
    daemonProtocolVersion: result.daemonProtocolVersion ?? null
  }
}

export async function getPlatformManifestReadiness(tag: string): Promise<ReleaseReadiness> {
  return (await readPlatformManifestReadiness(tag)).readiness
}

export async function readPlatformManifestReadiness(
  tag: string,
  feed: ReleaseFeedConfig = STABLYAI_RELEASE_FEED
): Promise<ManifestReadinessResult> {
  try {
    // A release is usable only when its platform manifest and every referenced installer exist.
    const manifestUrl = getReleaseManifestUrl(tag, feed)
    const res = await net.fetch(manifestUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (res.status === 404) {
      return { readiness: 'not-ready' }
    }
    if (!res.ok) {
      return { readiness: 'unavailable' }
    }
    const manifestText = await res.text()
    let manifest: ReturnType<typeof readManifest>
    try {
      manifest = readManifest(manifestText)
    } catch {
      return { readiness: 'not-ready' }
    }
    const { names, manifestVersion, daemonProtocolVersion } = manifest
    if (names.length === 0) {
      return { readiness: 'not-ready', manifestVersion, daemonProtocolVersion }
    }
    const assetResults = await Promise.all(
      names.map((assetName) => getReleaseAssetReadiness(tag, assetName, feed))
    )
    const readiness = assetResults.includes('not-ready')
      ? 'not-ready'
      : assetResults.includes('unavailable')
        ? 'unavailable'
        : 'ready'
    return { readiness, manifestVersion, daemonProtocolVersion }
  } catch {
    return { readiness: 'unavailable' }
  }
}
