import { app, shell, type BrowserWindow } from 'electron'
import type {
  QuitAndInstallAdmission,
  UpdateCheckOptions,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import { launchLocalBuilderSwap, runLocalBuilderBuild } from './custom-build-local-builder'
import {
  checkLatestCustomTarget,
  findPreparedCustomBuild,
  CUSTOM_RELEASES_PAGE,
  getLocalBuilderScriptPath
} from './custom-build-release-check'
import {
  launchPreparedCustomInstall,
  prepareRemoteCustomUpdate,
  type PreparedCustomInstall
} from './custom-build-remote-installer'
import { UpdaterSetup, type UpdaterSetupOptions } from './updater-setup'
import type { UpdateInstallTrigger } from './updater-state'

const CUSTOM_CHECK_INITIAL_DELAY_MS = 60_000
const CUSTOM_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const CUSTOM_BUILDING_RETRY_MS = 5 * 60 * 1000

/** Custom local builds (e.g. `1.4.308+custom.<sha>`) never invoke official electron-updater. */
export function isCustomLocalBuild(
  version = typeof app?.getVersion === 'function' ? app.getVersion() : ''
): boolean {
  return /(?:^|[-+])custom\./i.test(version)
}

export class CustomSafeUpdaterSetup extends UpdaterSetup {
  private customCheckInFlight = false
  private customBuildInFlight = false
  private customStagedReady = false
  private customAvailableVersion: string | null = null
  private customTagName: string | null = null
  private customReleaseUrl: string = CUSTOM_RELEASES_PAGE
  private customAssetUrl: string | null = null
  private customAssetName: string | null = null
  private preparedRemoteInstall: PreparedCustomInstall | null = null
  private customBeforeQuitCleanup: (() => void | Promise<void>) | null = null
  private customInitialTimer: ReturnType<typeof setTimeout> | null = null
  private customIntervalTimer: ReturnType<typeof setInterval> | null = null

  private clearCustomTimers(): void {
    if (this.customInitialTimer) {
      clearTimeout(this.customInitialTimer)
      this.customInitialTimer = null
    }
    if (this.customIntervalTimer) {
      clearInterval(this.customIntervalTimer)
      this.customIntervalTimer = null
    }
  }

  private armCustomBackgroundChecks(): void {
    this.clearCustomTimers()
    if (!this.updater.settings.areBackgroundChecksEnabled()) {
      return
    }
    this.customInitialTimer = setTimeout(() => {
      this.customInitialTimer = null
      void this.runCustomCheck(false)
    }, CUSTOM_CHECK_INITIAL_DELAY_MS)
    this.customIntervalTimer = setInterval(() => {
      void this.runCustomCheck(false)
    }, CUSTOM_CHECK_INTERVAL_MS)
  }

  private armCustomBuildingRetry(): void {
    if (this.customInitialTimer) {
      clearTimeout(this.customInitialTimer)
    }
    this.customInitialTimer = setTimeout(() => {
      this.customInitialTimer = null
      void this.runCustomCheck(false)
    }, CUSTOM_BUILDING_RETRY_MS)
  }

  private async runCustomCheck(userInitiated: boolean): Promise<void> {
    if (this.customCheckInFlight || this.customBuildInFlight || this.customStagedReady) {
      return
    }
    this.customCheckInFlight = true
    if (userInitiated) {
      this.updater.status.send({ state: 'checking', userInitiated: true }, { force: true })
    }
    try {
      const hasBuilder = getLocalBuilderScriptPath() !== null
      const prepared = hasBuilder ? findPreparedCustomBuild(app.getVersion()) : null
      // Unasked, offer only a build that already passed; asking for one may start it now.
      const result =
        prepared && (prepared.available || !userInitiated)
          ? prepared
          : await checkLatestCustomTarget(app.getVersion(), hasBuilder)
      if (result.building) {
        this.armCustomBuildingRetry()
        if (userInitiated) {
          this.updater.status.send(
            {
              state: 'error',
              message: `새 버전 ${result.version}을(를) 만드는 중입니다. 15분쯤 걸리며, 다 되면 업데이트 알림이 뜹니다.`,
              retryable: true,
              userInitiated: true
            },
            { force: true }
          )
        }
      } else if (result.available && result.version) {
        this.customAvailableVersion = result.version
        this.customTagName = result.tagName ?? null
        this.customReleaseUrl = result.releaseUrl || CUSTOM_RELEASES_PAGE
        this.customAssetUrl = result.assetUrl ?? null
        this.customAssetName = result.assetName ?? null
        this.updater.status.send(
          {
            state: 'available',
            version: result.version,
            releaseUrl: this.customReleaseUrl,
            changelog: null
          },
          { force: true }
        )
      } else if (userInitiated) {
        this.updater.status.send({ state: 'not-available', userInitiated: true }, { force: true })
      }
    } catch (err) {
      if (userInitiated) {
        const detail = err instanceof Error ? err.message : String(err)
        this.updater.status.send(
          {
            state: 'error',
            message: `커스텀 업데이트 확인 실패: ${detail}`,
            retryable: true,
            userInitiated: true
          },
          { force: true }
        )
      }
    } finally {
      this.customCheckInFlight = false
    }
  }

  override setupAutoUpdater(mainWindow: BrowserWindow | null, opts?: UpdaterSetupOptions): void {
    if (!isCustomLocalBuild()) {
      super.setupAutoUpdater(mainWindow, opts)
      return
    }
    this.updater.status.connectWindow(
      opts?.getMainWindow ?? (mainWindow ? () => mainWindow : this.updater.status.getMainWindow)
    )
    this.updater.settings.connect(opts ?? {})
    this.customBeforeQuitCleanup = opts?.onBeforeQuit ?? null
    this.armCustomBackgroundChecks()
  }

  override checkForUpdates(): void {
    if (!isCustomLocalBuild()) {
      super.checkForUpdates()
      return
    }
    void this.runCustomCheck(false)
  }

  override checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    if (!isCustomLocalBuild()) {
      super.checkForUpdatesFromMenu(options)
      return
    }
    void this.runCustomCheck(true)
  }

  override applyAutomaticUpdatesSetting(): void {
    if (!isCustomLocalBuild()) {
      super.applyAutomaticUpdatesSetting()
      return
    }
    this.armCustomBackgroundChecks()
  }

  override downloadUpdate(automatic = false): void {
    if (!isCustomLocalBuild()) {
      super.downloadUpdate(automatic)
      return
    }
    if (automatic || this.customBuildInFlight || this.customStagedReady) {
      return
    }
    const version = this.customAvailableVersion || app.getVersion()
    const builderScript = getLocalBuilderScriptPath()
    if (builderScript) {
      this.startLocalBuilderUpdate(builderScript, version)
      return
    }
    if (this.customAssetUrl && this.customAssetName) {
      this.startRemoteReleaseDownload(
        this.customAssetUrl,
        this.customAssetName,
        this.customTagName || version,
        version
      )
      return
    }
    void shell.openExternal(this.customReleaseUrl || CUSTOM_RELEASES_PAGE)
  }

  private emitDownloading(percent: number, version: string, detail?: string): void {
    const status: UpdateStatus = { state: 'downloading', percent, version, detail }
    this.updater.status.send(status, { force: true })
  }

  private emitDownloaded(version: string): void {
    this.customStagedReady = true
    this.updater.status.send(
      {
        state: 'downloaded',
        version,
        releaseUrl: this.customReleaseUrl,
        // Prevent UpdateCard from force-quitting mid-chat the instant a build/download completes.
        automaticDownload: true
      },
      { force: true }
    )
  }

  private emitDownloadError(message: string, version: string): void {
    this.updater.status.send(
      {
        state: 'error',
        message,
        failurePhase: 'download',
        version,
        retryable: true,
        userInitiated: true
      },
      { force: true }
    )
  }

  private startRemoteReleaseDownload(
    assetUrl: string,
    assetName: string,
    tagName: string,
    version: string
  ): void {
    this.customBuildInFlight = true
    this.emitDownloading(5, version)
    void prepareRemoteCustomUpdate({
      assetUrl,
      assetName,
      tagName,
      onProgress: (percent) => this.emitDownloading(percent, version)
    })
      .then((prepared) => {
        this.customBuildInFlight = false
        this.preparedRemoteInstall = prepared
        this.emitDownloaded(version)
      })
      .catch((err) => {
        this.customBuildInFlight = false
        const detail = err instanceof Error ? err.message : String(err)
        this.emitDownloadError(`커스텀 릴리스 다운로드 실패: ${detail}`, version)
      })
  }

  private startLocalBuilderUpdate(builderScript: string, version: string): void {
    this.customBuildInFlight = true
    runLocalBuilderBuild({
      builderScript,
      version,
      onProgress: ({ percent, detail }) => this.emitDownloading(percent, version, detail),
      onSuccess: () => {
        this.customBuildInFlight = false
        this.emitDownloaded(version)
      },
      onError: (message) => {
        this.customBuildInFlight = false
        this.emitDownloadError(message, version)
      }
    })
  }

  override quitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): QuitAndInstallAdmission {
    if (!isCustomLocalBuild()) {
      return super.quitAndInstall(trigger, isCurrentTeamRestart)
    }
    if (this.updater.handoff.isQuittingForUpdate) {
      return { accepted: true, deferred: true }
    }
    if (!this.customStagedReady) {
      return { accepted: false, reason: 'unsupported-install' }
    }
    const builderScript = getLocalBuilderScriptPath()
    if (!builderScript) {
      if (!this.preparedRemoteInstall) {
        return { accepted: false, reason: 'unsupported-install' }
      }
      this.updater.handoff.begin()
      launchPreparedCustomInstall(this.preparedRemoteInstall, this.customBeforeQuitCleanup)
      return { accepted: true }
    }
    this.updater.handoff.begin()
    launchLocalBuilderSwap(builderScript, this.customBeforeQuitCleanup)
    return { accepted: true }
  }
}
