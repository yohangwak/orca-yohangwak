import type { StatsCollector } from '../stats/collector'
import { attachAgentStatusStore } from './agent-session/status/attach-agent-status-store'
import { installCommandSurfaces } from './construction/install-command-surfaces'
import type { RuntimeConstructionDependencies } from './construction/runtime-construction-dependencies'
import type { RuntimeInstalledCommandSurfaces } from './construction/runtime-installed-command-surfaces'
import type { RuntimeKey } from './construction/runtime-key'
import type { RuntimeStore } from './construction/runtime-store-contract'
import { installRuntimeLinearCommandSurface } from './integrations/linear/runtime-linear-command-surface'
import type { AgentStatusStoreView } from './sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { runtimeInputs } from './parts/runtime-inputs'
import type { RuntimeParts } from './parts/runtime-part-list'
import { createRuntimeParts } from './parts/runtime-parts'
import { startRuntimeSubscriptions } from './parts/runtime-subscriptions'

/**
 * The front door of the runtime: RPC handlers, IPC and the CLI call it. Each of its `parts` owns one job
 * and its state. The file, git, review, skill, repository and browser commands are offered here
 * by `installCommandSurfaces`, and the Linear ones by `installRuntimeLinearCommandSurface`.
 */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- SAFETY: the constructor installs every name of the merged interface.
export class OrcaRuntimeService {
  readonly parts: RuntimeParts

  constructor(
    store?: RuntimeStore | null,
    stats?: StatsCollector,
    dependencies?: RuntimeConstructionDependencies
  ) {
    this.parts = createRuntimeParts(this, runtimeInputs(store, stats, dependencies))
    installCommandSurfaces(this, this.parts)
    startRuntimeSubscriptions(this.parts)
  }

  attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    return attachAgentStatusStore(this.parts, store)
  }

  onWorkspaceTabsChanged(
    ...args: Parameters<RuntimeParts['tabs']['onWorkspaceTabsChanged']>
  ): ReturnType<RuntimeParts['tabs']['onWorkspaceTabsChanged']> {
    return this.parts.tabs.onWorkspaceTabsChanged(...args)
  }

  readRemoteLayoutWorkspace(
    ...args: Parameters<RuntimeParts['tabs']['readRemoteLayoutWorkspace']>
  ): ReturnType<RuntimeParts['tabs']['readRemoteLayoutWorkspace']> {
    return this.parts.tabs.readRemoteLayoutWorkspace(...args)
  }

  readRemotePublishedLayout(
    ...args: Parameters<RuntimeParts['tabs']['readRemotePublishedLayout']>
  ): ReturnType<RuntimeParts['tabs']['readRemotePublishedLayout']> {
    return this.parts.tabs.readRemotePublishedLayout(...args)
  }

  onActiveSessionTabChanged(
    ...args: Parameters<RuntimeParts['tabs']['onActiveSessionTabChanged']>
  ): ReturnType<RuntimeParts['tabs']['onActiveSessionTabChanged']> {
    return this.parts.tabs.onActiveSessionTabChanged(...args)
  }

  readActiveSessionTab(
    ...args: Parameters<RuntimeParts['tabs']['readActiveSessionTab']>
  ): ReturnType<RuntimeParts['tabs']['readActiveSessionTab']> {
    return this.parts.tabs.readActiveSessionTab(...args)
  }

  armSetupTabAutoClose(
    ...args: Parameters<RuntimeParts['workspaceCreation']['armSetupTabAutoClose']>
  ): ReturnType<RuntimeParts['workspaceCreation']['armSetupTabAutoClose']> {
    return this.parts.workspaceCreation.armSetupTabAutoClose(...args)
  }

  expectSetupTabAutoClose(
    ...args: Parameters<RuntimeParts['workspaceCreation']['expectSetupTabAutoClose']>
  ): ReturnType<RuntimeParts['workspaceCreation']['expectSetupTabAutoClose']> {
    return this.parts.workspaceCreation.expectSetupTabAutoClose(...args)
  }

  isSetupTabAutoCloseEnabled(
    ...args: Parameters<RuntimeParts['workspaceCreation']['isSetupTabAutoCloseEnabled']>
  ): ReturnType<RuntimeParts['workspaceCreation']['isSetupTabAutoCloseEnabled']> {
    return this.parts.workspaceCreation.isSetupTabAutoCloseEnabled(...args)
  }
}

// oxlint-disable-next-line typescript/consistent-type-definitions, typescript/no-unsafe-declaration-merging -- SAFETY: see the class.
export interface OrcaRuntimeService extends RuntimeInstalledCommandSurfaces, RuntimeKey {}

installRuntimeLinearCommandSurface(OrcaRuntimeService.prototype)
