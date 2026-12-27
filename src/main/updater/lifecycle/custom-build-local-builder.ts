import { spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { stageForBuildLine, type BuildStage } from './custom-build-release-check'

const GIT_PROGRESS_LINE = /^[A-Z][a-z ]+:\s+\d+% \(/

function createLineReader(onLine: (line: string) => void): (text: string) => void {
  let pending = ''
  return (text) => {
    const lines = (pending + text).split(/[\r\n]+/)
    pending = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim()) {
        onLine(line.trim())
      }
    }
  }
}

export function runLocalBuilderBuild(opts: {
  builderScript: string
  version: string
  onProgress: (stage: BuildStage) => void
  onSuccess: () => void
  onError: (message: string) => void
}): void {
  let stage: BuildStage = { percent: 5 }
  const safeTmpDir = existsSync(tmpdir()) ? tmpdir() : '/tmp'
  const logPath = join(safeTmpDir, 'orca-custom-update.log')
  const logStream = createWriteStream(logPath, { flags: 'w' })
  logStream.on('error', () => {})
  let fatalLine = ''
  let lastStderrLine = ''
  opts.onProgress(stage)

  const child = spawn(
    opts.builderScript,
    ['--ai-resolve', '--stage-only', '--deploy-all', '--use-prepared'],
    {
      env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  const onLine = (line: string, isErr: boolean): void => {
    if (line.startsWith('ERROR:')) {
      fatalLine = line
    } else if (isErr && !GIT_PROGRESS_LINE.test(line)) {
      lastStderrLine = line
    }
    const next = stageForBuildLine(line, stage)
    if (next.percent !== stage.percent || next.detail !== stage.detail) {
      stage = next
      opts.onProgress(stage)
    }
  }
  const readStdout = createLineReader((line) => onLine(line, false))
  const readStderr = createLineReader((line) => onLine(line, true))
  child.stdout?.setEncoding('utf8').on('data', (text: string) => {
    logStream.write(text)
    readStdout(text)
  })
  child.stderr?.setEncoding('utf8').on('data', (text: string) => {
    logStream.write(text)
    readStderr(text)
  })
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
    const reason = fatalLine || lastStderrLine
    const tail = reason ? ` — ${reason.slice(0, 300)}` : ''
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
