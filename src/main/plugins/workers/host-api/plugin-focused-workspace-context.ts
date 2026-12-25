import type { PluginCapabilityKind } from '../../../../shared/plugins/capabilities/plugin-capabilities'
import { canReadPluginAgents, gatePluginActiveAgent } from './plugin-active-agent-projection'
import type { PluginHostServices, PluginWorktreeContext } from './plugin-host-method-bindings'
import type { PluginRuntimeDelegate } from './plugin-host-service-bindings'
import {
  projectPluginWorkspaceContext,
  type PluginWorkspaceContext,
  type PluginWorkspaceTerminal
} from './plugin-workspace-projection'

/** The workspace context with its focused agent and tabs, as the plugin's grants allow. */
export function projectPluginFocusedWorkspaceContext(
  services: PluginHostServices,
  context: PluginWorktreeContext | null,
  terminals: readonly PluginWorkspaceTerminal[],
  grantedCapabilities: readonly PluginCapabilityKind[] | null
): PluginWorkspaceContext {
  const tabRows = context
    ? services.readWorkspaceTabRows?.(context.worktreeId, context.executionHostId)
    : undefined
  return gatePluginActiveAgent(
    projectPluginWorkspaceContext(
      context,
      terminals,
      context ? services.resolveActiveAgent?.(context, terminals)?.activeAgent : undefined,
      tabRows
    ),
    canReadPluginAgents(grantedCapabilities)
  )
}

/** The host services the focused agent and tabs are read through. */
export function pluginFocusHostServices(
  delegate: PluginRuntimeDelegate
): Pick<PluginHostServices, 'resolveActiveAgent' | 'readWorkspaceTabRows'> {
  return {
    resolveActiveAgent: (context, terminals) => {
      try {
        return (
          delegate.resolveActiveAgent?.(context, terminals) ?? {
            activeAgent: undefined,
            target: {}
          }
        )
      } catch {
        // `activeAgent` is optional: a failed read leaves the rest of the context intact.
        return { activeAgent: undefined, target: {} }
      }
    },
    readWorkspaceTabRows: (worktreeId, executionHostId) =>
      delegate.readWorkspaceTabRows?.(worktreeId, executionHostId)
  }
}
