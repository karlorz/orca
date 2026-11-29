import { UpdaterStatus } from './updater-status'
import type { UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import type { UpdateCheckVariant } from './updater-types'

export abstract class UpdaterCheckVariant extends UpdaterStatus {
  protected getOptionsForUpdateCheckVariant(variant: UpdateCheckVariant): UpdateCheckOptions {
    switch (variant) {
      case 'perf':
        return { includePrerelease: true, includePerfPrerelease: true }
      case 'prerelease':
        return { includePrerelease: true }
      case 'default':
        return { includePrerelease: false }
    }
  }

  protected getUpdateCheckVariant(options?: UpdateCheckOptions): UpdateCheckVariant {
    const teamChannel = this.getTeamUpdatePolicy?.()?.updateChannel
    if (teamChannel) {
      return teamChannel === 'rc' ? 'prerelease' : 'default'
    }
    if (options?.includePerfPrerelease) {
      return 'perf'
    }
    if (options?.includePrerelease) {
      return 'prerelease'
    }
    // Persisted RC preference applies to routine checks; dev channels still require explicit tags.
    if (this.getReleaseChannelOverride?.() === 'rc') {
      return 'prerelease'
    }
    return 'default'
  }
}
