import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { getPluginsDataDir } from '../../../../plugins/discovery/plugin-discovery'
import { PluginKvStore } from '../../../../plugins/storage/plugin-storage-store'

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

const QUICK_PROMPTS_PLUGIN_KEY = 'local.quick-prompts'
const QUICK_PROMPTS_STORAGE_KEY = 'quick_prompts_data_v1'
const MAX_PROMPTS = 100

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
  const pluginsDataDir = getPluginsDataDir(resolvedUserData)
  const stored = new PluginKvStore(pluginsDataDir, QUICK_PROMPTS_PLUGIN_KEY, 'storage.json').get(
    QUICK_PROMPTS_STORAGE_KEY
  )
  const settings = new PluginKvStore(
    pluginsDataDir,
    QUICK_PROMPTS_PLUGIN_KEY,
    'settings.json'
  ).getAll()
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
