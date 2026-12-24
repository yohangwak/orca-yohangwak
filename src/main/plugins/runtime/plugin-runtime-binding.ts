import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
import type { NotificationSettings } from '../../../shared/notifications/notification-settings-types'
import type { PluginAgentStatusChangedPayload } from '../../../shared/plugins/events/plugin-events'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '../../../shared/plugins/workers/plugin-host-api-workspace-context'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginService } from '../plugin-service'
import { installPluginHookRunner } from '../hooks/plugin-hook-participants'
import { installPluginOpenedTerminalPruning } from '../workers/host-api/plugin-opened-terminals'
import { installPluginAutomationOwnershipEnd } from '../contributions/plugin-automation-ownership'
import { installPluginMcpServerSync } from '../contributions/plugin-mcp-server-sync'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { sharedMcpProcesses } from '../../mcp-servers/shared-process/shared-mcp-processes'
import { installPluginResidentWorkerWarmer } from '../workers/worker-admission/plugin-resident-worker'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { pluginAgentTaskTitles, type PluginAgentTask } from './plugin-agent-task-titles'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import type { DispatcherOptions } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import type { PluginRuntimeRpc } from '../workers/host-api/plugin-host-runtime-call'
import { resolvePluginActiveAgent, type PluginActiveAgentSources } from './plugin-active-agent'
import { focusedTabOfLiveRow } from './plugin-focused-tab'
import { localPluginChatSources } from './plugin-active-agent-chat'
import {
  pluginWorkspaceTerminal,
  terminalForPane,
  type PluginAgentStatusRow,
  type PluginWorkspaceTerminal
} from '../workers/host-api/plugin-workspace-projection'
import {
  readPluginWorkspaceTabRows,
  type PluginTabSnapshotSource
} from '../workers/host-api/plugin-workspace-tabs'
export { readPluginWorkspaceChange, watchPluginWorkspaceContext } from './plugin-workspace-watch'

export type PluginEvents = {
  emitEvent(event: PluginEventName, payload: unknown): void
  /** Whether any approved worker or open panel listens, so unheard events cost nothing. */
  wantsEvent(event: PluginEventName): boolean
}

type RuntimeDelegateSource = Omit<
  PluginRuntimeDelegate,
  | 'listAgentStatuses'
  | 'listAgentTaskTitles'
  | 'callRuntime'
  | 'readWorkspaceTabRows'
  | 'onWorkspaceTabsChanged'
> & {
  listAgentTasksByPaneKey(): Readonly<Record<string, PluginAgentTask>>
  /** The tab lists the runtime already holds; absent where it tracks none. */
  mobileSessionTabsByWorktree?: { get(worktreeId: string): PluginTabSnapshotSource | undefined }
  readRemoteLayoutWorkspace?(
    environmentId: string,
    worktreeId: string
  ): PluginTabSnapshotSource | undefined
  onWorkspaceTabsChanged?: PluginRuntimeDelegate['onWorkspaceTabsChanged']
  requireStore(): { getSettings(): { notifications?: NotificationSettings } }
}

/** Main's runtime, plus the hook server's agent rows, as the plugin host's delegate. */
export function pluginRuntimeDelegate(
  runtime: RuntimeDelegateSource,
  agentStatuses: () => readonly PluginAgentStatusRow[],
  callRuntime?: PluginRuntimeRpc,
  resolveActiveAgent?: PluginRuntimeDelegate['resolveActiveAgent']
): PluginRuntimeDelegate {
  return {
    ...(callRuntime ? { callRuntime } : {}),
    ...(resolveActiveAgent ? { resolveActiveAgent } : {}),
    resolveActiveWorktreeContext: () => runtime.resolveActiveWorktreeContext(),
    listTerminals: (...args) => runtime.listTerminals(...args),
    sendTerminal: (...args) => runtime.sendTerminal(...args),
    // Under the notifications switch, as an owner notice is: off reaches neither the desktop nor phones.
    dispatchPluginNotification: async (input) =>
      runtime.requireStore().getSettings().notifications?.enabled === false
        ? { delivered: false }
        : runtime.dispatchPluginNotification(input),
    listAgentStatuses: agentStatuses,
    listAgentTaskTitles: pluginAgentTaskTitles(() => runtime.listAgentTasksByPaneKey()),
    ...(runtime.mobileSessionTabsByWorktree
      ? {
          readWorkspaceTabRows: (worktreeId: string, executionHostId?: string) => {
            try {
              return readPluginWorkspaceTabRows(worktreeId, {
                hostId: executionHostId,
                // Keyed reads only: listing tabs would refresh every PTY provider.
                localSnapshot: (id) => runtime.mobileSessionTabsByWorktree?.get(id),
                remoteSnapshot: (environmentId, id) =>
                  runtime.readRemoteLayoutWorkspace?.(environmentId, id)
              })
            } catch {
              // A malformed snapshot row must never break the context's other fields.
              return undefined
            }
          }
        }
      : {}),
    ...(runtime.onWorkspaceTabsChanged
      ? {
          onWorkspaceTabsChanged: (listener) =>
            runtime.onWorkspaceTabsChanged?.(listener) ?? (() => {})
        }
      : {})
  }
}

/** The agent statuses plugins read (`listAgentStatuses`, `agent.listSessions`). A teammate's agent
 *  on this host is listed as a paired computer's is, in the Home it runs in; any other row is the
 *  hook server's own. */
export function pluginAgentStatuses(hookServer: {
  getStatusSnapshot(): readonly PluginAgentStatusRow[]
}): () => readonly PluginAgentStatusRow[] {
  return () =>
    hookServer.getStatusSnapshot().map((row) => {
      const home = row.worktreeId ? toWireWorkspaceId(row.worktreeId) : row.worktreeId
      return home === row.worktreeId ? row : { ...row, worktreeId: home }
    })
}

/** Binds the plugin host to main's runtime: its delegate, and the hooks Orca's own code runs. */
export function bindPluginRuntime(
  service: PluginService,
  runtime: OrcaRuntimeService,
  hookServer: { getStatusSnapshot(): readonly PluginAgentStatusRow[] },
  methodsOrConfig:
    | DispatcherOptions['methods']
    | Pick<DispatcherOptions, 'methods' | 'lazyGroups'> = DEFAULT_RPC_DISPATCH_CONFIG,
  lazyGroups?: DispatcherOptions['lazyGroups'],
  sessionsOrRegisterCleanup?:
    | Pick<PluginActiveAgentSources, 'getWorkspaceSession' | 'getRemoteLayoutSnapshotWorkspace'>
    | ((cleanup: () => void) => void),
  registerCleanupArg?: (cleanup: () => void) => void
): PluginRuntimeDelegate {
  const sessions =
    typeof sessionsOrRegisterCleanup === 'function' ? undefined : sessionsOrRegisterCleanup
  const registerCleanup =
    typeof sessionsOrRegisterCleanup === 'function' ? sessionsOrRegisterCleanup : registerCleanupArg
  const statuses = pluginAgentStatuses(hookServer)
  const resolved =
    'methods' in methodsOrConfig ? methodsOrConfig : { methods: methodsOrConfig, lazyGroups }
  const delegate = pluginRuntimeDelegate(
    runtime,
    statuses,
    pluginRuntimeRpc(runtime, resolved.methods, resolved.lazyGroups),
    sessions
      ? ({ worktreeId, executionHostId }, terminals) =>
          resolvePluginActiveAgent(
            {
              ...sessions,
              ...localPluginChatSources,
              readLiveFocusedTab: (id) => focusedTabOfLiveRow(runtime.readActiveSessionTab(id)),
              agentStatuses: statuses
            },
            { worktreeId, hostId: executionHostId, terminals }
          )
      : undefined
  )
  service.setRuntimeDelegate(delegate)
  installPluginHookRunner(service, runtime)
  const stopOpenedTerminalPruning = installPluginOpenedTerminalPruning(service)
  registerCleanup?.(stopOpenedTerminalPruning)
  const stopAutomationOwnershipEnd = installPluginAutomationOwnershipEnd(service, runtime)
  registerCleanup?.(stopAutomationOwnershipEnd)
  const stopMcpServerSync = installPluginMcpServerSync(service, () => {
    runtime.notifyMcpServersChanged()
    void sharedMcpProcesses.reconcile(mcpHostListFolder()).catch(() => {})
  })
  registerCleanup?.(stopMcpServerSync)
  installPluginResidentWorkerWarmer(service)
  return delegate
}

export async function listWorkspaceTerminals(
  delegate: PluginRuntimeDelegate,
  worktreeId: string
): Promise<PluginWorkspaceTerminal[]> {
  const { terminals } = await delegate.listTerminals(
    `id:${worktreeId}`,
    PLUGIN_WORKSPACE_TERMINAL_LIMIT,
    { includeVisualLayouts: false }
  )
  return terminals.map(pluginWorkspaceTerminal)
}

/**
 * `agent.status.changed` with the pane's `terminalId` and title, in arrival order. The lookup runs
 * only while some plugin listens: events queued behind a slow lookup share one terminal listing per
 * workspace, and are dropped once the last listener goes away.
 */
export function createPluginAgentStatusForwarder(
  delegate: PluginRuntimeDelegate,
  events: PluginEvents
): (project: () => PluginAgentStatusChangedPayload | null, terminalHandle?: string) => void {
  type Pending = { payload: PluginAgentStatusChangedPayload; terminalHandle?: string }
  const pending: Pending[] = []
  let draining = false
  const drain = async (): Promise<void> => {
    // Why: start a microtask later so a synchronous burst lands in one batch.
    await Promise.resolve()
    try {
      while (pending.length > 0) {
        const batch = pending.splice(0)
        const lookups = new Map<string, Promise<PluginWorkspaceTerminal[]>>()
        for (const { payload, terminalHandle } of batch) {
          // Why: each listing refreshes every PTY provider and host. Interest is rechecked here,
          // not only on admission, so a backlog left by a closed panel stops running inventories.
          if (!events.wantsEvent('agent.status.changed')) {
            pending.length = 0
            return
          }
          const { workspaceId } = payload
          let lookup = workspaceId ? lookups.get(workspaceId) : undefined
          if (workspaceId && !lookup) {
            lookup = listWorkspaceTerminals(delegate, workspaceId).catch(() => [])
            lookups.set(workspaceId, lookup)
          }
          const terminals = lookup ? await lookup : []
          const terminal = terminalForPane(terminals, { paneKey: payload.paneKey, terminalHandle })
          try {
            events.emitEvent('agent.status.changed', {
              ...payload,
              ...(terminal ? { terminalId: terminal.id } : {}),
              ...(terminal?.title ? { title: terminal.title } : {})
            })
          } catch {
            // Why: one failed delivery must not drop the rest of the batch or strand the queue.
          }
        }
      }
    } finally {
      // Why: cleared in the same turn as the last empty-queue check, so no event can strand.
      draining = false
    }
  }
  return (project, terminalHandle) => {
    if (!events.wantsEvent('agent.status.changed')) {
      return
    }
    const payload = project()
    if (!payload) {
      return
    }
    pending.push({ payload, terminalHandle })
    if (!draining) {
      draining = true
      void drain()
    }
  }
}
