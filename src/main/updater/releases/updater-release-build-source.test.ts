import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { listReleaseBuilds } from './updater-release-builds'
import { resolveTargetBuild } from './updater-release-build-target'

vi.mock('./updater-release-api-token', () => ({
  resolveReleaseApiToken: async () => null,
  rejectReleaseApiToken: () => undefined
}))

const macFork = { macFork: true }
const macAssets = [{ name: 'latest-mac.yml' }, { name: 'orca-macos-arm64.dmg' }]

afterEach(() => setMainHttpClient(null))

describe('Mac release build source', () => {
  it('lists and pins the fork train without accepting foreign release entries or dev channels', async () => {
    const urls: string[] = []
    setMainHttpClient({
      fetch: async (url) => {
        urls.push(url)
        if (url.startsWith('https://api.github.com/repos/karlorz/orca/releases?')) {
          return Response.json([
            {
              tag_name: 'v1.4.308-14',
              html_url: 'https://github.com/stablyai/orca/releases/tag/v1.4.296',
              assets: macAssets
            },
            { tag_name: 'v1.4.296', assets: macAssets },
            { tag_name: 'v1.4.309-0', assets: [] }
          ])
        }
        if (url.startsWith('https://api.github.com/repos/stablyai/orca/releases?')) {
          return Response.json([{ tag_name: 'v1.4.296', assets: macAssets }])
        }
        return new Response(null, { status: 404 })
      },
      proxySession: () => null
    })

    const release = {
      tag: 'v1.4.308-14',
      version: '1.4.308-14',
      channel: 'rc',
      name: null,
      publishedAt: null,
      releaseUrl: 'https://github.com/karlorz/orca/releases/tag/v1.4.308-14',
      installerUrl: 'https://github.com/karlorz/orca/releases/download/v1.4.308-14/orca-macos-arm64.dmg'
    }
    await expect(listReleaseBuilds('stable', 'darwin', 'arm64', macFork)).resolves.toEqual([release])
    await expect(listReleaseBuilds('rc', 'darwin', 'arm64', macFork)).resolves.toEqual([release])
    await expect(listReleaseBuilds('hourly', 'darwin', 'arm64', macFork)).resolves.toEqual([])
    expect(urls).toEqual([
      'https://api.github.com/repos/karlorz/orca/releases?per_page=100&page=1',
      'https://api.github.com/repos/karlorz/orca/releases?per_page=100&page=1'
    ])
    expect(resolveTargetBuild('rc', 'v1.4.308-14', macFork).feedUrl).toBe(
      'https://github.com/karlorz/orca/releases/download/v1.4.308-14'
    )
    expect(() => resolveTargetBuild('stable', 'v1.4.296', macFork)).toThrow()
    expect(() => resolveTargetBuild('adhoc', 'v1.4.308-14', macFork)).toThrow()

    const upstream = await listReleaseBuilds('stable', 'darwin', 'arm64')
    expect(upstream.map(({ releaseUrl }) => releaseUrl)).toEqual([
      'https://github.com/stablyai/orca/releases/tag/v1.4.296'
    ])
    expect(resolveTargetBuild('stable', 'v1.4.296').feedUrl).toBe(
      'https://github.com/stablyai/orca/releases/download/v1.4.296'
    )
  })
})
