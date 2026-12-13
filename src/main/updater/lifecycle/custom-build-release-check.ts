import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const UPSTREAM_RELEASES_API = 'https://api.github.com/repos/stablyai/orca/releases?per_page=15'
const CUSTOM_RELEASE_LATEST_API =
  'https://api.github.com/repos/yohangwak/orca-yohangwak/releases/latest'
export const CUSTOM_RELEASES_PAGE = 'https://github.com/yohangwak/orca-yohangwak/releases/latest'
const CUSTOM_FETCH_TIMEOUT_MS = 8_000

const PROGRESS_STAGES: readonly (readonly [string, number])[] = [
  ['==> Fetching', 10],
  ['==> Merging', 18],
  ['==> Resolving merge conflicts', 25],
  ['==> Syncing workspace', 35],
  ['==> Building desktop', 48],
  ['==> Packaging macOS', 72],
  ['==> Staging and signing', 84],
  ['==> Deploying', 90],
  ['==> Pushing', 95]
]

export type CustomReleaseCheck = {
  available: boolean
  version?: string
  releaseUrl?: string
}

type GitHubReleaseEntry = {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  html_url?: string
  published_at?: string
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

export function progressForBuildLine(line: string, current: number): number {
  for (const [marker, target] of PROGRESS_STAGES) {
    if (line.includes(marker)) {
      return Math.max(current, target)
    }
  }
  return current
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

function getLocalExecutableMtimeMs(): number | null {
  try {
    return statSync(process.execPath).mtimeMs
  } catch {
    return null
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

  const latest = (await fetchJsonWithTimeout(CUSTOM_RELEASE_LATEST_API)) as GitHubReleaseEntry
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
  return newer
    ? {
        available: true,
        version: latest.tag_name.replace(/^v/, '').replace(/-custom\./, '+custom.'),
        releaseUrl: latest.html_url || CUSTOM_RELEASES_PAGE
      }
    : { available: false }
}
