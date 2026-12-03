import { net } from 'electron'
import { compareVersions, isValidVersion } from './updater/releases/updater-fallback'
import {
  KARLORZ_FORK_RELEASE_FEED,
  STABLYAI_RELEASE_FEED,
  type ReleaseFeedConfig
} from './updater-release-feeds'
import { getPlatformManifestReadiness } from './updater-manifest-readiness'

export type { ReleaseFeedConfig } from './updater-release-feeds'
export {
  KARLORZ_FORK_RELEASE_FEED,
  STABLYAI_RELEASE_FEED,
  selectReleaseFeed
} from './updater-release-feeds'
export { getReleaseDownloadUrl, getReleaseDownloadUrlForFeed } from './updater-manifest-readiness'

const FETCH_TIMEOUT_MS = 5000
const MAX_MANIFEST_PROBE_CANDIDATES = 6

export function normalizeTagToVersion(tag: string): string {
  return tag.replace(/^v/i, '')
}

type ReleaseFeedTag = {
  tag: string
  version: string
}

export function isPerfPrereleaseTag(tag: string): boolean {
  const version = normalizeTagToVersion(tag)
  const match = version.match(/^\d+\.\d+\.\d+-([0-9A-Za-z-.]+)(?:\+[0-9A-Za-z-.]+)?$/)
  const identifiers = match?.[1]?.split('.') ?? []
  return (
    identifiers.length === 3 &&
    identifiers[0] === 'rc' &&
    /^\d+$/.test(identifiers[1]) &&
    identifiers[2] === 'perf'
  )
}

async function fetchReleaseFeedTags(
  feed: ReleaseFeedConfig = STABLYAI_RELEASE_FEED
): Promise<ReleaseFeedTag[] | null> {
  try {
    const res = await net.fetch(feed.repoAtomUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) {
      return null
    }
    const body = await res.text()
    const tags: ReleaseFeedTag[] = []
    const pattern = new RegExp(
      feed.tagHrefPattern.source,
      feed.tagHrefPattern.flags.includes('g')
        ? feed.tagHrefPattern.flags
        : `${feed.tagHrefPattern.flags}g`
    )

    for (const match of body.matchAll(pattern)) {
      const tag = match[1]
      const version = normalizeTagToVersion(tag)
      if (isValidVersion(version)) {
        tags.push({ tag, version })
      }
    }

    tags.sort((left, right) => compareVersions(right.version, left.version))
    return tags
  } catch {
    return null
  }
}

export async function fetchNewerForkDesktopReleaseTag(
  currentVersion: string,
  feed: ReleaseFeedConfig = KARLORZ_FORK_RELEASE_FEED
): Promise<string | null> {
  const tags = await fetchReleaseFeedTags(feed)
  if (!tags) {
    return null
  }

  const forkDesktopCandidates = tags.filter(({ tag }) => feed.desktopTagPattern.test(tag))
  if (forkDesktopCandidates.length === 0) {
    return null
  }

  const probeCandidates = forkDesktopCandidates.slice(0, MAX_MANIFEST_PROBE_CANDIDATES)
  for (const { tag } of probeCandidates) {
    const probe = await getPlatformManifestReadiness(tag, feed)
    if (
      probe.readiness === 'ready' &&
      probe.manifestVersion &&
      isValidVersion(probe.manifestVersion)
    ) {
      if (compareVersions(probe.manifestVersion, currentVersion) > 0) {
        return tag
      }
    }
  }

  return null
}

export {
  fetchNewerReleaseTag,
  fetchNewerReleaseTags,
  fetchNewerReleaseTagsWithReadiness
} from './updater/releases/updater-prerelease-feed'
export { fetchLatestStableReleaseTag } from './updater/releases/updater-latest-stable-release'
export type { FetchNewerReleaseTagsResult } from './updater/releases/updater-prerelease-feed'
