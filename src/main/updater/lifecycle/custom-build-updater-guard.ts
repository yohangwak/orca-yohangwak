import { spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, shell, type BrowserWindow } from 'electron'
import type {
  QuitAndInstallAdmission,
  UpdateCheckOptions,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import {
  checkLatestCustomTarget,
  CUSTOM_RELEASES_PAGE,
  getLocalBuilderScriptPath,
  progressForBuildLine
} from './custom-build-release-check'
import { UpdaterSetup, type UpdaterSetupOptions } from './updater-setup'
import type { UpdateInstallTrigger } from './updater-state'

const CUSTOM_CHECK_INITIAL_DELAY_MS = 60_000
const CUSTOM_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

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
  private customReleaseUrl: string = CUSTOM_RELEASES_PAGE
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
    if (!this.areBackgroundUpdateChecksEnabled()) {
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

  private async runCustomCheck(userInitiated: boolean): Promise<void> {
    if (this.customCheckInFlight || this.customBuildInFlight || this.customStagedReady) {
      return
    }
    this.customCheckInFlight = true
    if (userInitiated) {
      this.sendStatus({ state: 'checking', userInitiated: true }, { force: true })
    }
    try {
      const hasBuilder = getLocalBuilderScriptPath() !== null
      const result = await checkLatestCustomTarget(app.getVersion(), hasBuilder)
      if (result.available && result.version) {
        this.customAvailableVersion = result.version
        this.customReleaseUrl = result.releaseUrl || CUSTOM_RELEASES_PAGE
        this.sendStatus(
          {
            state: 'available',
            version: result.version,
            releaseUrl: this.customReleaseUrl,
            changelog: null
          },
          { force: true }
        )
      } else if (userInitiated) {
        this.sendStatus({ state: 'not-available', userInitiated: true }, { force: true })
      }
    } catch (err) {
      if (userInitiated) {
        const detail = err instanceof Error ? err.message : String(err)
        this.sendStatus(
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
    this.getMainWindow = opts?.getMainWindow ?? (mainWindow ? () => mainWindow : this.getMainWindow)
    this.onBeforeQuitCleanup = opts?.onBeforeQuit ?? null
    this.getAutomaticUpdateMode = opts?.getAutomaticUpdateMode ?? null
    this.getAutomaticUpdates = opts?.getAutomaticUpdates ?? null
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
    if (!builderScript) {
      void shell.openExternal(this.customReleaseUrl || CUSTOM_RELEASES_PAGE)
      return
    }

    this.customBuildInFlight = true
    let percent = 5
    const safeTmpDir = existsSync(tmpdir()) ? tmpdir() : '/tmp'
    const logPath = join(safeTmpDir, 'orca-custom-update.log')
    const logStream = createWriteStream(logPath, { flags: 'w' })
    logStream.on('error', () => {})
    let lastErrorLine = ''
    const emitProgress = (next: number): void => {
      percent = next
      const status: UpdateStatus = { state: 'downloading', percent, version }
      this.sendStatus(status, { force: true })
    }
    emitProgress(5)

    const child = spawn(builderScript, ['--ai-resolve', '--stage-only', '--deploy-all'], {
      env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const onChunk = (chunk: Buffer, isErr: boolean): void => {
      const text = chunk.toString('utf8')
      logStream.write(text)
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim()
        if (!line) {
          continue
        }
        if (isErr || line.startsWith('ERROR:')) {
          lastErrorLine = line
        }
        const next = progressForBuildLine(line, percent)
        if (next !== percent) {
          emitProgress(next)
        }
      }
    }
    child.stdout?.on('data', (chunk: Buffer) => onChunk(chunk, false))
    child.stderr?.on('data', (chunk: Buffer) => onChunk(chunk, true))
    child.on('error', (err) => {
      logStream.end()
      this.customBuildInFlight = false
      this.sendStatus(
        {
          state: 'error',
          message: `커스텀 업데이트 실행 실패: ${err.message} (로그: ${logPath})`,
          failurePhase: 'download',
          version,
          retryable: true,
          userInitiated: true
        },
        { force: true }
      )
    })
    child.on('close', (code) => {
      logStream.end()
      this.customBuildInFlight = false
      if (code === 0) {
        this.customStagedReady = true
        this.sendStatus(
          {
            state: 'downloaded',
            version,
            releaseUrl: this.customReleaseUrl,
            // Prevent UpdateCard from force-quitting mid-chat the instant a 5-min build completes.
            automaticDownload: true
          },
          { force: true }
        )
        return
      }
      const tail = lastErrorLine ? ` — ${lastErrorLine.slice(0, 160)}` : ''
      this.sendStatus(
        {
          state: 'error',
          message: `커스텀 업데이트 실패 (exit ${code ?? 'unknown'}${tail}). 로그: ${logPath}`,
          failurePhase: 'download',
          version,
          retryable: true,
          userInitiated: true
        },
        { force: true }
      )
    })
  }

  override quitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): QuitAndInstallAdmission {
    if (!isCustomLocalBuild()) {
      return super.quitAndInstall(trigger, isCurrentTeamRestart)
    }
    const builderScript = getLocalBuilderScriptPath()
    if (this.quittingForUpdate) {
      return { accepted: true, deferred: true }
    }
    if (!this.customStagedReady || !builderScript) {
      return { accepted: false, reason: 'unsupported-install' }
    }
    this.quittingForUpdate = true
    const swapLog = join(existsSync(tmpdir()) ? tmpdir() : '/tmp', 'orca-custom-swap.log')
    const helperEnv = { ...process.env }
    delete helperEnv.ORCA_BACKGROUND_LAUNCH
    if (helperEnv.TMPDIR?.includes('/oacp-')) {
      delete helperEnv.TMPDIR
    }
    const swapScript = [
      'pid="$1"; script="$2"; log="$3"',
      'i=0; while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 100 ]; do sleep 0.3; i=$((i+1)); done',
      'j=0; while pgrep -f "^/Applications/Orca Custom\\.app/Contents/MacOS/Orca($| )" >/dev/null 2>&1 && [ "$j" -lt 20 ]; do sleep 0.3; j=$((j+1)); done',
      '"$script" --install-staged >"$log" 2>&1 && open -a "Orca Custom"'
    ].join('\n')
    const launchAndQuit = (): void => {
      const helper = spawn(
        '/bin/sh',
        ['-c', swapScript, 'orca-custom-swap', String(process.pid), builderScript, swapLog],
        {
          detached: true,
          stdio: 'ignore',
          env: helperEnv
        }
      )
      helper.unref()
      app.quit()
    }
    Promise.resolve()
      .then(() => this.onBeforeQuitCleanup?.())
      .catch(() => {})
      .finally(launchAndQuit)
    return { accepted: true }
  }
}
