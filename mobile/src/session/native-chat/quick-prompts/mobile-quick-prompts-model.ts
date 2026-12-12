import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

export const mobileQuickPromptItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  text: z.string(),
  scope: z.enum(['global', 'project']),
  projectName: z.string().nullable(),
  mode: z.enum(['send', 'insert', 'copy']),
  pinned: z.boolean(),
  pinSlot: z.number().int().min(1).max(8).nullable(),
  confirm: z.boolean(),
  icon: z.string(),
  tone: z.string(),
  useCount: z.number(),
  lastUsedAt: z.number()
})

export const mobileQuickPromptsReplySchema = z.object({
  prompts: z.array(mobileQuickPromptItemSchema),
  composeOnlyMode: z.boolean()
})

export type MobileQuickPromptItem = z.infer<typeof mobileQuickPromptItemSchema>
export type MobileQuickPromptsSnapshot = z.infer<typeof mobileQuickPromptsReplySchema>

export const quickPromptsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.quick-prompts-read',
    method: 'settings.getQuickPrompts',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('quick-prompts', mobileQuickPromptsReplySchema)
  })
)

const MAX_PINNED_SLOTS = 8

/** Orders pinned prompts (slot 1..8, project before global) first, then remaining scoped prompts by recency. */
export function resolveMobileQuickPrompts(
  prompts: readonly MobileQuickPromptItem[],
  activeProjectName: string | null | undefined
): MobileQuickPromptItem[] {
  const scoped = prompts.filter(
    (item) =>
      item.scope === 'global' ||
      (Boolean(activeProjectName) &&
        item.scope === 'project' &&
        item.projectName === activeProjectName)
  )
  const slots: Array<MobileQuickPromptItem | null> = Array.from(
    { length: MAX_PINNED_SLOTS },
    () => null
  )
  const placedIds = new Set<string>()
  const pinned = scoped
    .filter((item) => item.pinned)
    .toSorted((a, b) => {
      if (a.scope !== b.scope) {
        return a.scope === 'project' ? -1 : 1
      }
      return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || (b.useCount ?? 0) - (a.useCount ?? 0)
    })
  for (const item of pinned) {
    if (item.pinSlot && item.pinSlot >= 1 && item.pinSlot <= MAX_PINNED_SLOTS) {
      const idx = item.pinSlot - 1
      if (!slots[idx]) {
        slots[idx] = item
        placedIds.add(item.id)
      }
    }
  }
  for (const item of pinned) {
    if (placedIds.has(item.id)) {
      continue
    }
    const freeIdx = slots.indexOf(null)
    if (freeIdx === -1) {
      break
    }
    slots[freeIdx] = item
    placedIds.add(item.id)
  }
  const rest = scoped
    .filter((item) => !placedIds.has(item.id))
    .toSorted((a, b) => {
      if (a.scope !== b.scope) {
        return a.scope === 'project' ? -1 : 1
      }
      return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || (b.useCount ?? 0) - (a.useCount ?? 0)
    })
  return [...slots.filter((item): item is MobileQuickPromptItem => item !== null), ...rest]
}

export function renderMobileQuickPromptTemplate(
  text: string,
  vars: { branch?: string | null; workspace?: string | null; clipboard?: string | null }
): string {
  return String(text ?? '')
    .replaceAll('{{branch}}', vars.branch ?? '')
    .replaceAll('{{workspace}}', vars.workspace ?? '')
    .replaceAll('{{clipboard}}', vars.clipboard ?? '')
}
