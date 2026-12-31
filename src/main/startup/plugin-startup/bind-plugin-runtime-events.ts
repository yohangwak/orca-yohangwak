import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PluginService } from '../../plugins/plugin-service'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setAgentToolHookTerminalResolver } from '../../agent-hooks/tool-events/agent-tool-call-reader'
import { bindChatAppPlugins } from '../../plugins/chat-apps/chat-app-plugin-slot'
import { projectPluginAgentStatusChangedPayload } from '../../plugins/events/plugin-agent-status-event'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import {
  bindPluginRuntime,
  createPluginAgentStatusForwarder,
  watchPluginWorkspaceContext
} from '../../plugins/runtime/plugin-runtime-binding'
import { watchPluginHookRows } from '../../plugins/runtime/plugin-workspace-watch'
import { watchPluginChatRecords } from '../../plugins/runtime/plugin-active-agent-chat'
import { emitPluginWorktreeLifecycle } from './emit-plugin-worktree-lifecycle'
import { bindPluginRpcServices, type PluginRpcHost } from './main-process-plugin-rpc'
import {
  setPluginInstallServicesForRpc,
  setPluginServiceForRpc
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginMarketplaceServicesPair } from './lazy-plugin-marketplace-services'

export type BindPluginRuntimeInput = PluginRpcHost & {
  pluginService: PluginService
  runtime: OrcaRuntimeService
  store: Store
  ensureMarketplaceServices: () => Promise<PluginMarketplaceServicesPair>
  registerRollback: (undo: () => void) => void
  bindHostViews: (
    plugins: PluginService,
    runtime: OrcaRuntimeService,
    registerRollback: (undo: () => void) => void
  ) => void
  bindHostNotices: (plugins: PluginService, store: Store) => void
}

export function bindMainProcessPluginRuntimeAndEvents(input: BindPluginRuntimeInput): void {
  const { pluginService, runtime, store, ensureMarketplaceServices, registerRollback } = input
  // Bound here, not in the IPC handlers: a headless serve never opens a window to register them.
  registerRollback(() => {
    setPluginHookRunner(null)
    setAgentToolHookTerminalResolver(null)
  })
  const { remoteServerLayouts } = runtime.parts.layout
  const pluginDelegate = bindPluginRuntime(
    pluginService,
    runtime,
    agentHookServer,
    undefined,
    undefined,
    {
      getWorkspaceSession: (hostId) => store.getWorkspaceSession(hostId),
      getRemoteLayoutSnapshotWorkspace: (environmentId, worktreeId) =>
        store.parts.remoteLayoutSnapshots.getRemoteLayoutSnapshotWorkspace(
          environmentId,
          worktreeId
        ),
      readPureClientRemoteFocus: (environmentId, worktreeId) => {
        const isPureClient = remoteServerLayouts.isPureClientOrFrozen(environmentId)
        if (!isPureClient) {
          return { isPureClient: false }
        }
        const cache = remoteServerLayouts.cacheFor(environmentId)
        return {
          isPureClient: true,
          layout: cache?.hadLiveSnapshot
            ? cache.get(worktreeId)
            : remoteServerLayouts.partitions.readLastSeenWorkspace(environmentId, worktreeId),
          tabSelection:
            remoteServerLayouts.partitions.readDesktopOverlay(environmentId)
              ?.tabSelectionByWorktree?.[worktreeId],
          tabFrame: remoteServerLayouts.tabFrames.get(environmentId, worktreeId)
        }
      }
    },
    registerRollback
  )
  registerRollback(() => {
    setPluginServiceForRpc(null)
    setPluginInstallServicesForRpc(null)
  })
  bindPluginRpcServices(store, pluginService, ensureMarketplaceServices, input)
  input.bindHostViews(pluginService, runtime, registerRollback)
  // Filter hook/worktree events server-side by each plugin subscription.
  const forwardAgentStatus = createPluginAgentStatusForwarder(pluginDelegate, pluginService)
  registerRollback(
    agentHookServer.subscribeEnrichedStatus((enriched) => {
      forwardAgentStatus(
        () => projectPluginAgentStatusChangedPayload(enriched, store),
        enriched.terminalHandle
      )
    })
  )
  registerRollback(
    watchPluginWorkspaceContext({
      delegate: pluginDelegate,
      events: pluginService,
      onSessionWritten: (listener) => store.onWorkspaceSessionWritten(listener),
      onStateWritten: (listener) => store.onStateWritten(listener),
      identityTriggers: [
        // The live rows follow a click within a window-graph sync, ahead of the session write.
        (notify) => runtime.onActiveSessionTabChanged((worktreeId) => notify({ worktreeId })),
        (notify) => watchPluginHookRows(agentHookServer, notify),
        (notify) =>
          store.parts.remoteLayoutSnapshots.onRemoteLayoutSnapshotChanged(
            (environmentId, worktreeId) =>
              notify({ environmentId, ...(worktreeId ? { worktreeId } : {}) })
          ),
        (notify) =>
          remoteServerLayouts.tabFrames.onChanged((environmentId, worktreeId) =>
            notify({ environmentId, ...(worktreeId ? { worktreeId } : {}) })
          ),
        (notify) =>
          remoteServerLayouts.onLayoutCommitted((environmentId) => notify({ environmentId })),
        (notify) =>
          remoteServerLayouts.partitions.overlay.onTabSelectionChanged(
            (environmentId, worktreeIds) => {
              if (worktreeIds.length === 0) {
                notify({ environmentId })
                return
              }
              for (const worktreeId of worktreeIds) {
                notify({ environmentId, worktreeId })
              }
            }
          ),
        watchPluginChatRecords
      ]
    })
  )
  registerRollback(
    runtime.parts.events.onWorktreeLifecycle((event) =>
      emitPluginWorktreeLifecycle(pluginService, event)
    )
  )
  input.bindHostNotices(pluginService, store)
  bindChatAppPlugins(pluginService)
  registerRollback(() => bindChatAppPlugins(null))
}
