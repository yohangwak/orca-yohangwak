// Usage: check-app-boots.mjs <app bundle> <expected version>
// Boots the packaged app hidden on a throwaway profile: runtime ready, right version, UI drawn.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const [appArg, expectedVersion] = process.argv.slice(2)
if (!appArg || !expectedVersion) {
  console.error('ERROR: usage: check-app-boots.mjs <app bundle> <expected version>')
  process.exit(2)
}
const app = resolve(appArg)
if (app.startsWith('/Applications/')) {
  // The cleanup below kills every process of this bundle.
  console.error('ERROR: refusing to test an installed app')
  process.exit(2)
}
const TIMEOUT_MS = 60_000
const root = mkdtempSync('/private/tmp/orca-custom-boot.')
const home = join(root, 'home')
const profile = join(root, 'profile')
mkdirSync(home)
mkdirSync(profile)
const env = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  HOME: home,
  USER: process.env.USER,
  SHELL: '/bin/zsh',
  LANG: 'en_US.UTF-8',
  TMPDIR: '/private/tmp',
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_DISABLE_MACOS_LOGIN_SHELL: '1'
}

async function readStatus() {
  const { stdout } = await promisify(execFile)(
    join(app, 'Contents/Resources/bin/orca'),
    ['status', '--json'],
    { env: { ...env, ORCA_USER_DATA_PATH: profile }, timeout: 10_000 }
  )
  return JSON.parse(stdout).result
}

async function readDrawnText() {
  const portFile = join(profile, 'DevToolsActivePort')
  if (!existsSync(portFile)) {
    return ''
  }
  const port = readFileSync(portFile, 'utf8').split('\n')[0]
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = targets.find((t) => t.type === 'page' && t.url.startsWith('file:'))
  if (!page) {
    return ''
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  try {
    return await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error('renderer did not answer')), 5_000)
      socket.onerror = () => fail(new Error('renderer connection failed'))
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression: 'document.body.innerText', returnByValue: true }
          })
        )
      socket.onmessage = (event) => {
        clearTimeout(timer)
        done(String(JSON.parse(event.data).result?.result?.value ?? '').trim())
      }
    })
  } finally {
    socket.close()
  }
}

async function check(child) {
  const deadline = Date.now() + TIMEOUT_MS
  let last = 'no response'
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return `the app quit on start (code ${child.exitCode ?? child.signalCode})`
    }
    try {
      const status = await readStatus()
      const text = await readDrawnText()
      const version = status.runtime?.appVersion
      if (status.runtime?.state === 'ready' && version !== expectedVersion) {
        return `wrong version ${version}`
      }
      if (
        status.runtime?.state === 'ready' &&
        status.app?.desktopWindowStatus === 'available' &&
        text.length > 0
      ) {
        return null
      }
      last = `runtime=${status.runtime?.state} window=${status.app?.desktopWindowStatus} text=${text.length}`
    } catch (error) {
      last = String(error.message).split('\n')[0]
    }
    await delay(1_000)
  }
  return `not ready in ${TIMEOUT_MS / 1000}s (${last})`
}

// Its helpers and terminal host outlive the main process; all carry this app or profile path.
function stopLeftovers() {
  const own = [root, `${app}/Contents/`]
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,command='], {
    encoding: 'utf8',
    maxBuffer: 1 << 26
  })
  for (const row of rows.split('\n')) {
    const [, pid, command] = row.match(/^\s*(\d+) (.*)$/) ?? []
    if (
      pid &&
      Number(pid) !== process.pid &&
      own.some((path) => command.includes(path)) &&
      !command.includes('check-app-boots')
    ) {
      try {
        process.kill(Number(pid), 'SIGKILL')
      } catch {}
    }
  }
}

const logFile = join(root, 'app.log')
const log = openSync(logFile, 'w')
const child = spawn(
  join(app, 'Contents/MacOS/Orca'),
  ['--use-mock-keychain', '--remote-debugging-port=0'],
  {
    env: { ...env, ORCA_E2E_HOME_DIR: home, ORCA_E2E_USER_DATA_DIR: profile },
    stdio: ['ignore', log, log]
  }
)
const began = Date.now()
const problem = await check(child)
child.kill('SIGTERM')
await delay(1_500)
stopLeftovers()
if (problem) {
  console.error(readFileSync(logFile, 'utf8').split('\n').slice(-20).join('\n'))
  console.error(`ERROR: the built app does not start: ${problem}`)
} else {
  console.log(
    `App starts: ${expectedVersion}, window drawn (${Math.round((Date.now() - began) / 1000)}s)`
  )
}
await delay(500)
rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(problem ? 1 : 0)
