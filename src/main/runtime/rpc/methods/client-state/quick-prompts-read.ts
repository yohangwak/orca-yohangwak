import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'

export type QuickPromptMode = 'send' | 'insert' | 'copy'
export type QuickPromptScope = 'global' | 'project'

export type QuickPromptEntry = {
  id: string
  label: string
  text: string
  scope: QuickPromptScope
  projectName: string | null
  mode: QuickPromptMode
  pinned: boolean
  pinSlot: number | null
  confirm: boolean
  icon: string
  tone: string
  useCount: number
  lastUsedAt: number
}

export type QuickPromptsPayload = {
  prompts: QuickPromptEntry[]
  composeOnlyMode: boolean
}

const QUICK_PROMPTS_PLUGIN_KEYS = ['local.quick-prompts', 'yohangwak.quick-prompts'] as const
const QUICK_PROMPTS_STORAGE_KEY = 'quick_prompts_data_v1'
const MAX_PROMPTS = 100

function readJsonRecord(filePath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function resolvePluginDataDir(pluginsDataDir: string): string {
  let bestDir = join(pluginsDataDir, QUICK_PROMPTS_PLUGIN_KEYS[0])
  let bestMtime = -1
  for (const key of QUICK_PROMPTS_PLUGIN_KEYS) {
    const dir = join(pluginsDataDir, key)
    try {
      const mtime = statSync(join(dir, 'storage.json')).mtimeMs
      if (mtime > bestMtime) {
        bestMtime = mtime
        bestDir = dir
      }
    } catch {
      // Try next installed publisher key
    }
  }
  return bestDir
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asMode(value: unknown): QuickPromptMode {
  return value === 'insert' || value === 'copy' ? value : 'send'
}

function asScope(value: unknown): QuickPromptScope {
  return value === 'project' ? 'project' : 'global'
}

function asPinSlot(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8
    ? value
    : null
}

function normalizeSnippet(raw: unknown): QuickPromptEntry | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const obj = raw as Record<string, unknown>
  const id = asString(obj.id).trim()
  const label = asString(obj.label).trim()
  const text = asString(obj.text)
  if (!id || !label || !text.trim()) {
    return null
  }
  return {
    id,
    label,
    text,
    scope: asScope(obj.scope),
    projectName:
      typeof obj.projectName === 'string' && obj.projectName.trim() ? obj.projectName.trim() : null,
    mode: asMode(obj.mode),
    pinned: obj.pinned === true,
    pinSlot: asPinSlot(obj.pinSlot),
    confirm: obj.confirm === true,
    icon: asString(obj.icon).trim(),
    tone: asString(obj.tone, 'neutral').trim() || 'neutral',
    useCount: typeof obj.useCount === 'number' && Number.isFinite(obj.useCount) ? obj.useCount : 0,
    lastUsedAt:
      typeof obj.lastUsedAt === 'number' && Number.isFinite(obj.lastUsedAt) ? obj.lastUsedAt : 0
  }
}

export function readQuickPromptsForMobile(userDataPath?: string): QuickPromptsPayload {
  const resolvedUserData = userDataPath ?? getAppEnvironment().getPath('userData')
  const pluginDir = resolvePluginDataDir(join(resolvedUserData, 'plugins-data'))
  const storageDoc = readJsonRecord(join(pluginDir, 'storage.json'))
  const stored = storageDoc ? storageDoc[QUICK_PROMPTS_STORAGE_KEY] : null
  const settings = readJsonRecord(join(pluginDir, 'settings.json')) ?? {}
  const rawSnippets =
    stored &&
    typeof stored === 'object' &&
    Array.isArray((stored as Record<string, unknown>).snippets)
      ? ((stored as Record<string, unknown>).snippets as unknown[])
      : []
  const prompts: QuickPromptEntry[] = []
  for (const item of rawSnippets) {
    const normalized = normalizeSnippet(item)
    if (normalized) {
      prompts.push(normalized)
      if (prompts.length >= MAX_PROMPTS) {
        break
      }
    }
  }
  return {
    prompts,
    composeOnlyMode: settings.composeOnlyMode === true
  }
}
