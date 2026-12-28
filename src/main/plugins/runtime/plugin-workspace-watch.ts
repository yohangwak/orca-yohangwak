import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../../shared/worktree/id'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type {
  PluginActiveAgentResolution,
  PluginActiveAgentTarget
} from '../workers/host-api/plugin-active-agent-projection'
import type {
  PluginWorkspaceContext,
  PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'
import type { PluginTabRow } from '../workers/host-api/plugin-workspace-tabs'

// Short: a click, an agent starting or a session id arriving should not wait on a save.
const IDENTITY_CHANGE_DEBOUNCE_MS = 25

/** Local and SSH workspaces share the local tab list; each paired server has its own. */
function tabListHostKey(executionHostId: string | null | undefined): string {
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID
}

function readActiveAgent(
  delegate: PluginRuntimeDelegate,
  context: { worktreeId: string; executionHostId?: ExecutionHostId },
  terminals: readonly PluginWorkspaceTerminal[]
): PluginActiveAgentResolution {
  try {
    return (
      delegate.resolveActiveAgent?.(context, terminals) ?? { activeAgent: undefined, target: {} }
    )
  } catch {
    // `activeAgent` is optional: a failed read leaves the rest of the context intact.
    return { activeAgent: undefined, target: {} }
  }
}

/** What a context read adds for the focused workspace: its active agent and its tabs. */
export function readPluginWorkspaceFocus(
  delegate: PluginRuntimeDelegate,
  context: { worktreeId: string; executionHostId?: ExecutionHostId } | null,
  terminals: readonly PluginWorkspaceTerminal[]
): PluginActiveAgentResolution & { tabRows: PluginTabRow[] | undefined } {
  const { activeAgent, target } = context
    ? readActiveAgent(delegate, context, terminals)
    : { activeAgent: undefined, target: {} }
  const tabRows = context
    ? delegate.readWorkspaceTabRows?.(context.worktreeId, context.executionHostId)
    : undefined
  return { activeAgent, target, tabRows }
}

/** Where a noisy source's change happened, so a watcher can skip what the focus does not show. */
export type PluginIdentityChange = {
  worktreeId?: string
  paneKey?: string
  sessionIds?: readonly string[]
  environmentId?: string
}

export type PluginIdentityTrigger = (notify: (change?: PluginIdentityChange) => void) => () => void

export type WatchedFocus = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  terminals: readonly PluginWorkspaceTerminal[]
  /** Undefined while the context leaves it out, which differs from a known `null`. */
  activeAgent: string | undefined
  target: PluginActiveAgentTarget
}

/** The focus a watcher compares later changes against; null when nothing is focused. */
export function watchedPluginFocus(read: {
  change: { context: PluginWorkspaceContext }
  worktreeId: string | null
  executionHostId?: ExecutionHostId
  terminals: readonly PluginWorkspaceTerminal[]
  target: PluginActiveAgentTarget
}): WatchedFocus | null {
  return read.worktreeId
    ? {
        worktreeId: read.worktreeId,
        ...(read.executionHostId ? { executionHostId: read.executionHostId } : {}),
        terminals: read.terminals,
        activeAgent: JSON.stringify(read.change.context?.activeAgent),
        target: read.target
      }
    : null
}

function touchesFocus(focus: WatchedFocus, change: PluginIdentityChange): boolean {
  const { target } = focus
  if (change.worktreeId !== undefined && !worktreeIdsEqual(change.worktreeId, focus.worktreeId)) {
    return false
  }
  if (change.environmentId !== undefined && change.environmentId !== target.environmentId) {
    return false
  }
  if (change.paneKey !== undefined) {
    const prefix = target.tabId === undefined ? null : `${target.tabId}:`
    if (!prefix || !change.paneKey.startsWith(prefix)) {
      return false
    }
    if (target.leafId && change.paneKey !== `${prefix}${target.leafId}`) {
      return false
    }
  }
  return (
    change.sessionIds === undefined ||
    (target.sessionId !== undefined && change.sessionIds.includes(target.sessionId))
  )
}

/**
 * The workspace watcher's sources beside session writes: tab lists, and `identityTriggers`, which
 * move the focused tab or its agent without a session write (a click, hook rows, chat records, a
 * paired host's layout). Each reports where it happened; one that touches the focus re-reads the
 * agent from memory and, when that moved, the whole context. Nothing is armed while no plugin
 * listens.
 */
export function watchPluginFocusSources(
  input: {
    delegate: PluginRuntimeDelegate
    events: { wantsEvent(event: 'workspace.changed'): boolean }
    identityTriggers?: readonly PluginIdentityTrigger[]
    identityDelayMs?: number
  },
  watcher: {
    isDisposed(): boolean
    seen(): { checked: boolean; focus: WatchedFocus | null }
    forget(): void
    schedule(): void
    check(): Promise<void>
  }
): () => void {
  let identityTimer: ReturnType<typeof setTimeout> | null = null
  const checkIdentity = (): void => {
    identityTimer = null
    if (watcher.isDisposed()) {
      return
    }
    if (!input.events.wantsEvent('workspace.changed')) {
      watcher.forget()
      return
    }
    const { checked, focus } = watcher.seen()
    if (!checked) {
      // The first listener arrived after the last read: nothing is known yet to compare against.
      void watcher.check()
      return
    }
    if (!focus) {
      return
    }
    const { activeAgent, target } = readActiveAgent(input.delegate, focus, focus.terminals)
    // Why the target too: two plain shells can read the same, and later changes name the new pane.
    if (
      JSON.stringify(activeAgent) !== focus.activeAgent ||
      JSON.stringify(target) !== JSON.stringify(focus.target)
    ) {
      void watcher.check()
    }
  }
  const scheduleIdentity = (change?: PluginIdentityChange): void => {
    if (watcher.isDisposed()) {
      return
    }
    // Why: a change nobody heard must not leave a baseline a later listener's replay disagrees with.
    if (!input.events.wantsEvent('workspace.changed')) {
      watcher.forget()
      return
    }
    const { checked, focus } = watcher.seen()
    if (checked && (!focus || (change && !touchesFocus(focus, change)))) {
      return
    }
    identityTimer ??= setTimeout(
      checkIdentity,
      input.identityDelayMs ?? IDENTITY_CHANGE_DEBOUNCE_MS
    )
  }
  // Tab order, titles and membership change in the tab list, which no session write may follow.
  const stopTabs =
    input.delegate.onWorkspaceTabsChanged?.((change) => {
      if (!input.events.wantsEvent('workspace.changed')) {
        watcher.forget()
        return
      }
      const { checked, focus } = watcher.seen()
      if (
        !checked ||
        focus === null ||
        (tabListHostKey(change.executionHostId) === tabListHostKey(focus.executionHostId) &&
          (change.worktreeId === null || change.worktreeId === focus.worktreeId))
      ) {
        watcher.schedule()
      }
    }) ?? (() => {})
  const stopIdentity = (input.identityTriggers ?? []).map((subscribe) =>
    subscribe(scheduleIdentity)
  )
  return () => {
    stopTabs()
    for (const stop of stopIdentity) {
      stop()
    }
    if (identityTimer) {
      clearTimeout(identityTimer)
    }
    identityTimer = null
  }
}

type HookRowIdentity = { paneKey: string; worktreeId?: string | null }

/** Committed row changes cover a first status, an Orca session id settling after the hook, a
 *  dismissed row and a cleared pane, none of which is an enriched status. */
export function watchPluginHookRows(
  hookServer: {
    subscribeStatusRowMutations(
      listener: (mutation: {
        before: HookRowIdentity | null
        after: HookRowIdentity | null
      }) => void
    ): () => void
  },
  notify: (change: PluginIdentityChange) => void
): () => void {
  return hookServer.subscribeStatusRowMutations(({ before, after }) => {
    for (const row of [before, after]) {
      if (row) {
        notify({ paneKey: row.paneKey, ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}) })
      }
    }
  })
}
