import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginAgentStatusRow } from '../workers/host-api/plugin-workspace-projection'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  readPluginWorkspaceTabRows,
  type PluginTabSnapshotSource
} from '../workers/host-api/plugin-workspace-tabs'
import { resolvePluginActiveAgent, type PluginActiveAgentSources } from './plugin-active-agent'
import { localPluginChatSources } from './plugin-active-agent-chat'
import { focusedTabOfLiveRow } from './plugin-focused-tab'

export type PluginTabsRuntimeSource = {
  /** The tab lists the runtime already holds; absent where it tracks none. */
  mobileSessionTabsByWorktree?: { get(worktreeId: string): PluginTabSnapshotSource | undefined }
  readRemoteLayoutWorkspace?(
    environmentId: string,
    worktreeId: string
  ): PluginTabSnapshotSource | undefined
  readRemotePublishedLayout?(
    environmentId: string,
    worktreeId: string
  ): PublishedWorkspaceLayout | undefined
  onWorkspaceTabsChanged?: PluginRuntimeDelegate['onWorkspaceTabsChanged']
}

/** The delegate's tab-list members, for a runtime that tracks tabs. */
export function pluginWorkspaceTabsDelegate(
  runtime: PluginTabsRuntimeSource
): Pick<PluginRuntimeDelegate, 'readWorkspaceTabRows' | 'onWorkspaceTabsChanged'> {
  return {
    ...(runtime.mobileSessionTabsByWorktree
      ? {
          readWorkspaceTabRows: (worktreeId: string, executionHostId?: string) => {
            try {
              return readPluginWorkspaceTabRows(worktreeId, {
                hostId: executionHostId,
                // Keyed reads only: listing tabs would refresh every PTY provider.
                localSnapshot: (id) => runtime.mobileSessionTabsByWorktree?.get(id),
                remoteSnapshot: (environmentId, id) =>
                  runtime.readRemoteLayoutWorkspace?.(environmentId, id),
                remotePublishedLayout: (environmentId, id) =>
                  runtime.readRemotePublishedLayout?.(environmentId, id)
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

/** The delegate's `resolveActiveAgent`; undefined without the stored sessions it reads. */
export function pluginActiveAgentResolver(
  sessions:
    | Pick<
        PluginActiveAgentSources,
        'getWorkspaceSession' | 'getRemoteLayoutSnapshotWorkspace' | 'readPureClientRemoteFocus'
      >
    | undefined,
  runtime: Pick<OrcaRuntimeService, 'readActiveSessionTab'>,
  agentStatuses: () => readonly PluginAgentStatusRow[]
): PluginRuntimeDelegate['resolveActiveAgent'] {
  return sessions
    ? ({ worktreeId, executionHostId }, terminals) =>
        resolvePluginActiveAgent(
          {
            ...sessions,
            ...localPluginChatSources,
            readLiveFocusedTab: (id) => focusedTabOfLiveRow(runtime.readActiveSessionTab(id)),
            agentStatuses
          },
          { worktreeId, hostId: executionHostId, terminals }
        )
    : undefined
}
