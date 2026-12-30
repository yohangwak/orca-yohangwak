import { execFile, spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import {
  isAllowedCustomAssetUrl,
  resolveCustomAppBundlePath,
  resolveCustomWindowsInstallDir
} from './custom-build-release-check'

const execFileAsync = promisify(execFile)

export type PreparedCustomInstall =
  | { kind: 'mac-bundle'; stagedAppPath: string; cleanupDir: string; targetBundlePath: string }
  | { kind: 'win-portable'; stagingDir: string; installDir: string; tagName: string }
  | { kind: 'win-setup'; installerPath: string }

function getSafeTmpDir(): string {
  const candidate = tmpdir()
  if (candidate && existsSync(candidate)) {
    return candidate
  }
  return process.platform === 'win32' ? process.env.TEMP || '.' : '/tmp'
}

function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

async function downloadAssetToFile(
  assetUrl: string,
  destPath: string,
  onProgress: (percent: number) => void
): Promise<void> {
  if (!isAllowedCustomAssetUrl(assetUrl)) {
    throw new Error('허용되지 않은 업데이트 다운로드 URL입니다.')
  }
  const res = await fetch(assetUrl, {
    redirect: 'follow',
    headers: { 'User-Agent': 'orca-yohangwak-updater' }
  })
  if (!res.ok) {
    throw new Error(`릴리스 다운로드 실패 (HTTP ${res.status})`)
  }
  if (res.url && !isAllowedCustomAssetUrl(res.url)) {
    throw new Error('허용되지 않은 리다이렉트 호스트입니다.')
  }
  if (!res.body) {
    throw new Error('빈 다운로드 응답입니다.')
  }
  const totalBytes = Number(res.headers.get('content-length') || '0')
  const stream = createWriteStream(destPath)
  let received = 0
  let lastPercent = 10
  onProgress(10)
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value) {
        received += value.byteLength
        if (!stream.write(value)) {
          await new Promise<void>((resolve) => stream.once('drain', resolve))
        }
        if (totalBytes > 0) {
          const next = Math.min(70, 10 + Math.floor((received / totalBytes) * 60))
          if (next > lastPercent) {
            lastPercent = next
            onProgress(next)
          }
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      stream.end((err?: Error | null) => (err ? reject(err) : resolve()))
    })
  } catch (err) {
    stream.destroy()
    rmSync(destPath, { force: true })
    throw err
  }
}

export async function prepareRemoteCustomUpdate(opts: {
  assetUrl: string
  assetName: string
  tagName: string
  onProgress: (percent: number) => void
}): Promise<PreparedCustomInstall> {
  const safeTmp = getSafeTmpDir()
  const safeTag = opts.tagName.replace(/[^a-zA-Z0-9._-]/g, '_')

  if (process.platform === 'darwin') {
    const targetBundlePath = resolveCustomAppBundlePath()
    if (!targetBundlePath) {
      throw new Error('현재 실행 중인 커스텀 앱 번들 경로를 확인할 수 없습니다.')
    }
    const workDir = join(safeTmp, `orca-custom-dl-${Date.now()}`)
    const zipPath = join(workDir, 'update.zip')
    const extractDir = join(workDir, 'extracted')
    mkdirSync(extractDir, { recursive: true })
    try {
      await downloadAssetToFile(opts.assetUrl, zipPath, opts.onProgress)
      opts.onProgress(76)
      await execFileAsync('ditto', ['-xk', zipPath, extractDir], { timeout: 120_000 })
      const stagedAppPath = join(extractDir, 'Orca Custom.app')
      if (!existsSync(stagedAppPath)) {
        throw new Error('압축 해제 결과에 Orca Custom.app이 없습니다.')
      }
      opts.onProgress(90)
      await execFileAsync('codesign', ['--verify', '--deep', '--strict', stagedAppPath], {
        timeout: 60_000
      })
      rmSync(zipPath, { force: true })
      opts.onProgress(96)
      return { kind: 'mac-bundle', stagedAppPath, cleanupDir: workDir, targetBundlePath }
    } catch (err) {
      rmSync(workDir, { recursive: true, force: true })
      throw err
    }
  }

  if (process.platform === 'win32' && opts.assetName.endsWith('-portable.zip')) {
    const installDir =
      resolveCustomWindowsInstallDir() ??
      (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'orca-custom') : null)
    if (!installDir || !/custom/i.test(installDir)) {
      throw new Error('Windows 커스텀 설치 경로를 확인할 수 없습니다.')
    }
    const stagingDir = join(dirname(installDir), '.orca-custom.staging')
    const zipPath = join(safeTmp, `orca-yohangwak-${safeTag}.zip`)
    try {
      await downloadAssetToFile(opts.assetUrl, zipPath, opts.onProgress)
      opts.onProgress(76)
      rmSync(stagingDir, { recursive: true, force: true })
      mkdirSync(stagingDir, { recursive: true })
      const expandScript =
        "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:ORCA_ZIP -DestinationPath $env:ORCA_STAGING -Force"
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          encodePowerShell(expandScript)
        ],
        {
          env: { ...process.env, ORCA_ZIP: zipPath, ORCA_STAGING: stagingDir },
          timeout: 180_000
        }
      )
      if (!existsSync(join(stagingDir, 'Orca.exe'))) {
        throw new Error('압축 해제 결과에 Orca.exe가 없습니다.')
      }
      writeFileSync(join(stagingDir, '.custom-release-tag'), opts.tagName, 'utf8')
      rmSync(zipPath, { force: true })
      opts.onProgress(96)
      return { kind: 'win-portable', stagingDir, installDir, tagName: opts.tagName }
    } catch (err) {
      rmSync(zipPath, { force: true })
      rmSync(stagingDir, { recursive: true, force: true })
      throw err
    }
  }

  if (process.platform === 'win32' && opts.assetName.endsWith('-setup.exe')) {
    const installerPath = join(safeTmp, `orca-yohangwak-${safeTag}-setup.exe`)
    await downloadAssetToFile(opts.assetUrl, installerPath, opts.onProgress)
    opts.onProgress(96)
    return { kind: 'win-setup', installerPath }
  }

  throw new Error('이 플랫폼에서는 인앱 커스텀 설치를 지원하지 않습니다.')
}

export function launchPreparedCustomInstall(
  prepared: PreparedCustomInstall,
  onBeforeQuitCleanup: (() => Promise<void> | void) | null
): void {
  const helperEnv = { ...process.env }
  delete helperEnv.ORCA_BACKGROUND_LAUNCH
  if (helperEnv.TMPDIR?.includes('/oacp-')) {
    delete helperEnv.TMPDIR
  }

  const runHelperAndQuit = (): void => {
    if (prepared.kind === 'mac-bundle') {
      const parentDir = dirname(prepared.targetBundlePath)
      const incoming = join(parentDir, '.Orca Custom.app.incoming')
      const backup = join(parentDir, '.Orca Custom.app.backup')
      const swapLog = join(getSafeTmpDir(), 'orca-custom-swap.log')
      const swapScript = [
        'pid="$1"; staged="$2"; target="$3"; incoming="$4"; backup="$5"; cleanup="$6"; log="$7"',
        'exec >"$log" 2>&1',
        'i=0; while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 400 ]; do sleep 0.3; i=$((i+1)); done',
        'if kill -0 "$pid" 2>/dev/null; then echo "still running"; exit 1; fi',
        'rm -rf "$incoming" "$backup"',
        'if ! ditto "$staged" "$incoming" || ! codesign --verify --deep --strict "$incoming"; then rm -rf "$incoming"; open -a "$target"; exit 1; fi',
        'xattr -dr com.apple.quarantine "$incoming" 2>/dev/null || true',
        'mv "$target" "$backup"',
        'if ! mv "$incoming" "$target"; then mv "$backup" "$target" 2>/dev/null || true; open -a "$target"; exit 1; fi',
        'rm -rf "$backup" "$cleanup"',
        'open -a "$target"'
      ].join('\n')
      const helper = spawn(
        '/bin/sh',
        [
          '-c',
          swapScript,
          'orca-custom-remote-swap',
          String(process.pid),
          prepared.stagedAppPath,
          prepared.targetBundlePath,
          incoming,
          backup,
          prepared.cleanupDir,
          swapLog
        ],
        { detached: true, stdio: 'ignore', env: helperEnv }
      )
      helper.unref()
      app.quit()
      return
    }

    if (prepared.kind === 'win-portable') {
      const backupDir = join(dirname(prepared.installDir), '.orca-custom.backup')
      const swapPs = [
        "$ErrorActionPreference='Stop'",
        'try { Wait-Process -Id ([int]$env:ORCA_SWAP_PID) -Timeout 30 -ErrorAction SilentlyContinue } catch {}',
        'Start-Sleep -Milliseconds 500',
        'if (Test-Path $env:ORCA_SWAP_BACKUP) { Remove-Item $env:ORCA_SWAP_BACKUP -Recurse -Force }',
        '$moved = $false',
        'for ($i = 0; $i -lt 10 -and -not $moved; $i++) {',
        '  try { Move-Item -Path $env:ORCA_SWAP_TARGET -Destination $env:ORCA_SWAP_BACKUP -Force; $moved = $true } catch { Start-Sleep -Milliseconds 500 }',
        '}',
        'if (-not $moved) { exit 1 }',
        'try { Move-Item -Path $env:ORCA_SWAP_STAGING -Destination $env:ORCA_SWAP_TARGET -Force } catch { Move-Item -Path $env:ORCA_SWAP_BACKUP -Destination $env:ORCA_SWAP_TARGET -Force; exit 1 }',
        'Remove-Item $env:ORCA_SWAP_BACKUP -Recurse -Force -ErrorAction SilentlyContinue',
        'Start-Process (Join-Path $env:ORCA_SWAP_TARGET "Orca.exe")'
      ].join('\n')
      const helper = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-WindowStyle',
          'Hidden',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          encodePowerShell(swapPs)
        ],
        {
          detached: true,
          stdio: 'ignore',
          env: {
            ...helperEnv,
            ORCA_SWAP_PID: String(process.pid),
            ORCA_SWAP_STAGING: prepared.stagingDir,
            ORCA_SWAP_TARGET: prepared.installDir,
            ORCA_SWAP_BACKUP: backupDir
          }
        }
      )
      helper.unref()
      app.quit()
      return
    }

    const helper = spawn(prepared.installerPath, [], {
      detached: true,
      stdio: 'ignore',
      env: helperEnv
    })
    helper.unref()
    app.quit()
  }

  Promise.resolve()
    .then(() => onBeforeQuitCleanup?.())
    .catch(() => {})
    .finally(runHelperAndQuit)
}
