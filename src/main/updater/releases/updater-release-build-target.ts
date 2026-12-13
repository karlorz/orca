import {
  getReleaseRepoForChannel,
  hasDedicatedReleaseRepo,
  isCanonicalForkDesktopVersion,
  KARLORZ_FORK_REPO,
  normalizeTagToVersion,
  type ReleaseChannel
} from '../../../shared/updater/release-channel'
import { UpdaterCodedError } from '../lifecycle/updater-coded-error'
import { isValidVersion } from './updater-fallback'

export function isForkReleaseTag(tag: string, version: string): boolean {
  return tag === `v${version}` && isCanonicalForkDesktopVersion(version)
}

export function getReleaseDownloadUrlForRepo(repo: string, tag: string): string {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`
}

export function resolveTargetBuild(
  channel: ReleaseChannel,
  tag: string,
  options?: { macFork: boolean }
): { tag: string; version: string; feedUrl: string } {
  const version = normalizeTagToVersion(tag)
  const macFork = options?.macFork === true
  if (
    !isValidVersion(version) ||
    (macFork && (hasDedicatedReleaseRepo(channel) || !isForkReleaseTag(tag, version)))
  ) {
    throw new UpdaterCodedError('invalidReleaseTag', { tag })
  }
  const repo = macFork ? KARLORZ_FORK_REPO : getReleaseRepoForChannel(channel)
  return { tag, version, feedUrl: getReleaseDownloadUrlForRepo(repo, tag) }
}
