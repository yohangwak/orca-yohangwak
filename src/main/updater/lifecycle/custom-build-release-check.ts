import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, win32 as win32Path } from 'node:path'

const UPSTREAM_RELEASES_API = 'https://api.github.com/repos/stablyai/orca/releases?per_page=15'
const CUSTOM_RELEASES_API =
  'https://api.github.com/repos/yohangwak/orca-yohangwak/releases?per_page=10'
export const CUSTOM_RELEASES_PAGE = 'https://github.com/yohangwak/orca-yohangwak/releases/latest'
const CUSTOM_FETCH_TIMEOUT_MS = 8_000
const CUSTOM_MAC_ASSET_NAME = 'orca-yohangwak-mac-arm64.zip'
const CUSTOM_WIN_PORTABLE_ASSET_NAME = 'orca-yohangwak-win-x64-portable.zip'
const CUSTOM_WIN_SETUP_ASSET_NAME = 'orca-yohangwak-win-x64-setup.exe'

export type BuildStage = { percent: number; detail?: string }

const PROGRESS_STAGES: readonly (readonly [string, number, string])[] = [
  ['==> Fetching', 10, '최신 코드 받는 중'],
  ['==> Merging', 18, '최신 버전 합치는 중'],
  ['==> Resolving merge conflicts', 25, 'AI가 충돌 해결 중 (10분 안팎)'],
  ['==> Verifying AI-resolved merge', 30, '합친 코드 검증 중'],
  ['==> Verification failed', 32, 'AI가 오류 고치는 중'],
  ['==> Syncing workspace', 35, '구성 요소 설치 중'],
  ['==> Building desktop', 48, '앱 빌드 중'],
  ['==> build:desktop failed', 60, 'AI가 빌드 오류 고치는 중'],
  ['==> Packaging macOS', 72, '앱 묶는 중'],
  ['==> Staging and signing', 84, '앱 서명 중'],
  ['==> Checking that the built app starts', 92, '앱이 켜지는지 확인 중']
]

export type CustomReleaseCheck = {
  available: boolean
  /** Released, but its download for this computer is still being built. */
  building?: boolean
  version?: string
  tagName?: string
  releaseUrl?: string
  assetUrl?: string
  assetName?: string
}

type GitHubReleaseAsset = {
  name?: string
  state?: string
  browser_download_url?: string
}

type GitHubReleaseEntry = {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  html_url?: string
  published_at?: string
  assets?: GitHubReleaseAsset[]
}

function parseSemverCore(raw: string): [number, number, number] | null {
  const m = raw
    .trim()
    .replace(/^v/, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function compareSemverCore(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) {
      return a[i] - b[i]
    }
  }
  return 0
}

function parseCustomSha(raw: string): string | null {
  const m = raw.match(/[-+]custom\.([0-9a-f]+)/i)
  return m ? m[1].toLowerCase() : null
}

export function getLocalBuilderScriptPath(): string | null {
  if (process.platform !== 'darwin') {
    return null
  }
  const candidate = join(homedir(), '.local', 'bin', 'update-orca-custom')
  return existsSync(candidate) ? candidate : null
}

export function getWindowsUpdaterScriptPath(
  platform: NodeJS.Platform = process.platform,
  localAppData = process.env.LOCALAPPDATA
): string | null {
  if (platform !== 'win32' || !localAppData) {
    return null
  }
  const candidate = join(localAppData, 'Programs', 'orca-custom-updater', 'update-orca-custom.ps1')
  return existsSync(candidate) ? candidate : null
}

export function isAllowedCustomAssetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') {
      return false
    }
    if (
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith('/yohangwak/orca-yohangwak/releases/download/')
    ) {
      return true
    }
    return (
      parsed.hostname === 'objects.githubusercontent.com' ||
      parsed.hostname === 'release-assets.githubusercontent.com'
    )
  } catch {
    return false
  }
}

/** Resolve the running `.app` bundle path, refusing Official `Orca.app`. */
export function resolveCustomAppBundlePath(
  execPath = process.execPath,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform !== 'darwin') {
    return null
  }
  const marker = '/Contents/MacOS/'
  const idx = execPath.indexOf(marker)
  if (idx <= 0) {
    return null
  }
  const bundlePath = execPath.slice(0, idx)
  const name = basename(bundlePath)
  if (!name.toLowerCase().endsWith('.app') || !/custom/i.test(name)) {
    return null
  }
  return bundlePath
}

/** Resolve the Windows side-by-side custom install dir, refusing Official `orca`. */
export function resolveCustomWindowsInstallDir(
  execPath = process.execPath,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform !== 'win32') {
    return null
  }
  const dir = win32Path.dirname(execPath)
  const leaf = win32Path.basename(dir)
  if (!leaf || !/custom/i.test(leaf)) {
    return null
  }
  return dir
}

export function selectPlatformReleaseAsset(
  assets: readonly GitHubReleaseAsset[] | undefined,
  opts: {
    platform?: NodeJS.Platform
    arch?: string
    useWindowsPortable?: boolean
  } = {}
): { assetUrl: string; assetName: string } | null {
  if (!Array.isArray(assets) || assets.length === 0) {
    return null
  }
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  let targetName: string | null = null
  if (platform === 'darwin' && arch === 'arm64') {
    targetName = CUSTOM_MAC_ASSET_NAME
  } else if (platform === 'win32') {
    targetName = opts.useWindowsPortable
      ? CUSTOM_WIN_PORTABLE_ASSET_NAME
      : CUSTOM_WIN_SETUP_ASSET_NAME
  }
  if (!targetName) {
    return null
  }
  const found = assets.find(
    (a) =>
      a.name === targetName &&
      (a.state ?? 'uploaded') === 'uploaded' &&
      typeof a.browser_download_url === 'string'
  )
  if (!found?.browser_download_url || !isAllowedCustomAssetUrl(found.browser_download_url)) {
    return null
  }
  return { assetUrl: found.browser_download_url, assetName: targetName }
}

/** Percent never goes back, but the stage can: a failed check returns to fixing. */
export function stageForBuildLine(line: string, current: BuildStage): BuildStage {
  const stage = PROGRESS_STAGES.find(([marker]) => line.includes(marker))
  return stage ? { percent: Math.max(current.percent, stage[1]), detail: stage[2] } : current
}

async function fetchJsonWithTimeout(url: string): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CUSTOM_FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'orca-yohangwak-updater'
      }
    })
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

const SAME_VERSION_PUBLISH_SKEW_MS = 2 * 60 * 1000
const RELEASE_BUILD_WINDOW_MS = 90 * 60 * 1000

function getLocalExecutableMtimeMs(): number | null {
  try {
    return statSync(process.execPath).mtimeMs
  } catch {
    return null
  }
}

const PREPARED_BUILD_FILE = join(homedir(), '.local', 'share', 'orca-custom', 'ready')

/** The build the hourly job finished and checked (`v1.4.324 <sha>`), when it is not what runs now. */
export function findPreparedCustomBuild(
  currentVersion: string,
  readyFile = PREPARED_BUILD_FILE
): CustomReleaseCheck {
  const [tag, sha] = existsSync(readyFile)
    ? readFileSync(readyFile, 'utf8').trim().split(/\s+/)
    : []
  const readyCore = tag ? parseSemverCore(tag) : null
  const currentCore = parseSemverCore(currentVersion)
  if (!tag || !sha || !readyCore || !currentCore) {
    return { available: false }
  }
  const order = compareSemverCore(readyCore, currentCore)
  const runningSha = parseCustomSha(currentVersion)
  if (order < 0 || (order === 0 && (!runningSha || sha.startsWith(runningSha)))) {
    return { available: false }
  }
  return {
    available: true,
    // Why: the same release rebuilt with our fixes looked like an update that was already installed.
    version: tag.replace(/^v/, '') + (order === 0 ? `+custom.${sha.slice(0, 12)}` : ''),
    releaseUrl: `https://github.com/stablyai/orca/releases/tag/${tag}`
  }
}

export async function checkLatestCustomTarget(
  currentVersion: string,
  hasLocalBuilder: boolean
): Promise<CustomReleaseCheck> {
  const currentCore = parseSemverCore(currentVersion)
  if (!currentCore) {
    return { available: false }
  }
  if (hasLocalBuilder) {
    const list = (await fetchJsonWithTimeout(UPSTREAM_RELEASES_API)) as GitHubReleaseEntry[]
    const stable = (Array.isArray(list) ? list : []).find(
      (r) =>
        !r.draft &&
        !r.prerelease &&
        typeof r.tag_name === 'string' &&
        /^v\d+\.\d+\.\d+$/.test(r.tag_name)
    )
    if (!stable?.tag_name) {
      return { available: false }
    }
    const latestCore = parseSemverCore(stable.tag_name)
    if (latestCore && compareSemverCore(latestCore, currentCore) > 0) {
      return {
        available: true,
        version: stable.tag_name.replace(/^v/, ''),
        releaseUrl:
          stable.html_url || `https://github.com/stablyai/orca/releases/tag/${stable.tag_name}`
      }
    }
    return { available: false }
  }

  const releases = (await fetchJsonWithTimeout(CUSTOM_RELEASES_API)) as GitHubReleaseEntry[]
  const latest = (Array.isArray(releases) ? releases : [])
    .filter((r) => !r.draft && !r.prerelease)
    .sort((a, b) => Date.parse(b.published_at ?? '') - Date.parse(a.published_at ?? ''))[0]
  if (!latest?.tag_name) {
    return { available: false }
  }
  const latestCore = parseSemverCore(latest.tag_name)
  if (!latestCore) {
    return { available: false }
  }
  const cmp = compareSemverCore(latestCore, currentCore)
  const latestSha = parseCustomSha(latest.tag_name)
  const currentSha = parseCustomSha(currentVersion)
  const publishedMs = latest.published_at ? Date.parse(latest.published_at) : Number.NaN
  const localMtimeMs = getLocalExecutableMtimeMs()
  const sameCoreIsNewer =
    cmp === 0 &&
    Boolean(latestSha && currentSha && latestSha !== currentSha) &&
    (Number.isNaN(publishedMs) ||
      localMtimeMs === null ||
      publishedMs > localMtimeMs + SAME_VERSION_PUBLISH_SKEW_MS)
  const newer = cmp > 0 || sameCoreIsNewer
  if (!newer) {
    return { available: false }
  }
  const useWindowsPortable =
    process.platform === 'win32' &&
    (getWindowsUpdaterScriptPath() !== null || resolveCustomWindowsInstallDir() !== null)
  const asset = selectPlatformReleaseAsset(latest.assets, { useWindowsPortable })
  const version = latest.tag_name.replace(/^v/, '').replace(/-custom\./, '+custom.')
  if (!asset && Date.now() - publishedMs < RELEASE_BUILD_WINDOW_MS) {
    return { available: false, building: true, version }
  }
  return {
    available: true,
    version,
    tagName: latest.tag_name,
    releaseUrl: latest.html_url || CUSTOM_RELEASES_PAGE,
    assetUrl: asset?.assetUrl,
    assetName: asset?.assetName
  }
}
