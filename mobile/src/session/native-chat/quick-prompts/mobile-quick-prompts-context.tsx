import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { MobileSessionGroups } from '../../mobile-session-groups'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import {
  quickPromptsRead,
  resolveMobileQuickPrompts,
  type MobileQuickPromptItem,
  type MobileQuickPromptsSnapshot
} from './mobile-quick-prompts-model'

type MobileQuickPromptsContextValue = {
  client: RpcClient | null
  connState: ConnectionState
  projectName: string | null
  workspaceName: string | null
  branch: string | null
  onToast: (message: string, durationMs?: number) => void
}

const MobileQuickPromptsContext = createContext<MobileQuickPromptsContextValue | null>(null)
const snapshotCache = new WeakMap<RpcClient, MobileQuickPromptsSnapshot>()

export type MobileQuickPromptsController = Pick<
  MobileSessionGroups,
  'connection' | 'workspace' | 'feedback'
>

export function MobileNativeChatQuickPromptsProvider({
  controller,
  children
}: {
  controller: MobileQuickPromptsController
  children: ReactNode
}): React.JSX.Element {
  const client = controller.connection.pairedHostClient ?? controller.connection.client
  const value = useMemo<MobileQuickPromptsContextValue>(
    () => ({
      client,
      connState: controller.connection.connState,
      projectName: controller.workspace.worktreeRepo,
      workspaceName: controller.workspace.worktreeName,
      branch: controller.workspace.worktreeBranch,
      onToast: controller.feedback.showToast
    }),
    [
      client,
      controller.connection.connState,
      controller.workspace.worktreeRepo,
      controller.workspace.worktreeName,
      controller.workspace.worktreeBranch,
      controller.feedback.showToast
    ]
  )
  return (
    <MobileQuickPromptsContext.Provider value={value}>
      {children}
    </MobileQuickPromptsContext.Provider>
  )
}

export function useMobileQuickPrompts(): {
  prompts: readonly MobileQuickPromptItem[]
  composeOnlyMode: boolean
  workspaceName: string | null
  branch: string | null
  onToast: (message: string, durationMs?: number) => void
} | null {
  const ctx = useContext(MobileQuickPromptsContext)
  const [snapshot, setSnapshot] = useState<MobileQuickPromptsSnapshot | null>(() =>
    ctx?.client ? (snapshotCache.get(ctx.client) ?? null) : null
  )
  const client = ctx?.client ?? null
  const connected = ctx?.connState === 'connected'

  useEffect(() => {
    if (!client) {
      setSnapshot(null)
      return
    }
    const cached = snapshotCache.get(client)
    if (cached) {
      setSnapshot(cached)
    }
    if (!connected) {
      return
    }
    let cancelled = false
    void quickPromptsRead
      .request(client)
      .then((response) => {
        if (cancelled) {
          return
        }
        const parsed = quickPromptsRead.interpret(response)
        if (!parsed.accepted) {
          return
        }
        snapshotCache.set(client, parsed.value)
        setSnapshot(parsed.value)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [client, connected])

  const prompts = useMemo(
    () => (snapshot ? resolveMobileQuickPrompts(snapshot.prompts, ctx?.projectName) : []),
    [snapshot, ctx?.projectName]
  )

  if (!ctx) {
    return null
  }
  return {
    prompts,
    composeOnlyMode: snapshot?.composeOnlyMode === true,
    workspaceName: ctx.workspaceName,
    branch: ctx.branch,
    onToast: ctx.onToast
  }
}
