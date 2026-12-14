import { spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { progressForBuildLine } from './custom-build-release-check'

export function runLocalBuilderBuild(opts: {
  builderScript: string
  version: string
  onProgress: (percent: number) => void
  onSuccess: () => void
  onError: (message: string) => void
}): void {
  let percent = 5
  const safeTmpDir = existsSync(tmpdir()) ? tmpdir() : '/tmp'
  const logPath = join(safeTmpDir, 'orca-custom-update.log')
  const logStream = createWriteStream(logPath, { flags: 'w' })
  logStream.on('error', () => {})
  let lastErrorLine = ''
  opts.onProgress(percent)

  const child = spawn(opts.builderScript, ['--ai-resolve', '--stage-only', '--deploy-all'], {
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
        percent = next
        opts.onProgress(percent)
      }
    }
  }
  child.stdout?.on('data', (chunk: Buffer) => onChunk(chunk, false))
  child.stderr?.on('data', (chunk: Buffer) => onChunk(chunk, true))
  child.on('error', (err) => {
    logStream.end()
    opts.onError(`커스텀 업데이트 실행 실패: ${err.message} (로그: ${logPath})`)
  })
  child.on('close', (code) => {
    logStream.end()
    if (code === 0) {
      opts.onSuccess()
      return
    }
    const tail = lastErrorLine ? ` — ${lastErrorLine.slice(0, 160)}` : ''
    opts.onError(`커스텀 업데이트 실패 (exit ${code ?? 'unknown'}${tail}). 로그: ${logPath}`)
  })
}

export function launchLocalBuilderSwap(
  builderScript: string,
  onBeforeQuitCleanup: (() => Promise<void> | void) | null
): void {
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
    .then(() => onBeforeQuitCleanup?.())
    .catch(() => {})
    .finally(launchAndQuit)
}
