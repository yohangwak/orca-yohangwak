import { app, type BrowserWindow } from 'electron'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import { UpdaterSetup, type UpdaterSetupOptions } from './updater-setup'
import type { UpdateInstallTrigger } from './updater-state'

/** Custom local builds (e.g. `1.4.308+custom.<sha>`) disable official auto-updates so they are never overwritten. */
export function isCustomLocalBuild(
  version = typeof app?.getVersion === 'function' ? app.getVersion() : ''
): boolean {
  return /(?:^|[-+])custom\./i.test(version)
}

export function customLocalBuildUpdateNotice(
  version = typeof app?.getVersion === 'function' ? app.getVersion() : ''
): UpdateStatus {
  return {
    state: 'error',
    message: `Orca Custom (${version}) 빌드에서는 공식 자동 업데이트가 비활성화되어 있습니다. 터미널에서 'update-orca-custom'을 실행해 최신화하세요.`,
    retryable: false,
    userInitiated: true
  }
}

export class CustomSafeUpdaterSetup extends UpdaterSetup {
  override setupAutoUpdater(mainWindow: BrowserWindow | null, opts?: UpdaterSetupOptions): void {
    if (isCustomLocalBuild()) {
      this.getMainWindow =
        opts?.getMainWindow ?? (mainWindow ? () => mainWindow : this.getMainWindow)
      return
    }
    super.setupAutoUpdater(mainWindow, opts)
  }

  override checkForUpdates(): void {
    if (isCustomLocalBuild()) {
      return
    }
    super.checkForUpdates()
  }

  override checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    if (isCustomLocalBuild()) {
      this.sendStatus(customLocalBuildUpdateNotice(), { force: true })
      return
    }
    super.checkForUpdatesFromMenu(options)
  }

  override downloadUpdate(automatic = false): void {
    if (isCustomLocalBuild()) {
      return
    }
    super.downloadUpdate(automatic)
  }

  override applyAutomaticUpdatesSetting(): void {
    if (isCustomLocalBuild()) {
      this.clearAutomaticUpdateTimers()
      this.cancelInFlightBackgroundUpdateCheck()
      return
    }
    super.applyAutomaticUpdatesSetting()
  }

  override quitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): void {
    if (isCustomLocalBuild()) {
      return
    }
    super.quitAndInstall(trigger, isCurrentTeamRestart)
  }
}
