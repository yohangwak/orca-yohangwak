import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import { splitRepoReorderByHost } from './repo-reorder-host-split'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { captureBaseRepoOrderIdentities } from './repo-base-order'
import {
  createApplyCanonicalProjectOrderState,
  createRepoReorderPlanner
} from './repo-ordering-canonical'
import type { RepoSlice } from './repo-state'

export function createRepoOrderingActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'setActiveRepo' | 'reorderRepos' | 'applyCanonicalProjectOrderState'> {
  let latestReorderGeneration = 0
  const planReorder = createRepoReorderPlanner(get)

  return {
    setActiveRepo: (projectId) => set({ activeRepoId: projectId }),

    applyCanonicalProjectOrderState: createApplyCanonicalProjectOrderState(set),

    reorderRepos: async (orderedIds, options) => {
      // Optimistically apply the new order for instant sidebar update; resync only if main rejects (racing add/remove).
      const previous = get().repos
      const remainingById = new Map<string, { repos: Repo[]; nextIndex: number }>()
      for (const repo of previous) {
        const existing = remainingById.get(repo.id)
        if (existing) {
          existing.repos.push(repo)
        } else {
          remainingById.set(repo.id, { repos: [repo], nextIndex: 0 })
        }
      }
      const next: Repo[] = []
      for (const id of orderedIds) {
        const remaining = remainingById.get(id)
        const repo = remaining?.repos[remaining.nextIndex]
        if (remaining) {
          remaining.nextIndex += 1
        }
        if (repo) {
          next.push(repo)
        }
      }
      if (next.length !== previous.length) {
        // Caller passed a non-permutation — refuse to apply locally.
        return
      }
      const generation = ++latestReorderGeneration
      const manualRepoOrder = getManualRepoOrder(next)
      set({
        repos: next,
        baseRepoOrderIdentities: captureBaseRepoOrderIdentities(next),
        manualRepoOrder,
        folderWorkspacePathStatuses: {}
      })
      try {
        // Why: each host persists only its own repos and rejects non-permutations; dispatch one per-host permutation per owner.
        const groups = splitRepoReorderByHost(orderedIds, next, get().settings)
        const reorder = planReorder(generation, previous, next, groups, options)
        const [outcomes] = await Promise.all([
          Promise.allSettled(
            reorder.changedGroups.map(async (group) => {
              const parsed = parseExecutionHostId(group.hostId)
              const target =
                parsed?.kind === 'runtime'
                  ? ({ kind: 'environment', environmentId: parsed.environmentId } as const)
                  : ({ kind: 'local' } as const)
              return target.kind === 'local'
                ? window.api.repos.reorderForHost({
                    hostId: group.hostId,
                    orderedIds: group.orderedIds
                  })
                : callRuntimeRpc<{ status: 'applied' | 'rejected' }>(
                    target,
                    'repo.reorder',
                    { orderedIds: group.orderedIds, ...reorder.canonicalParams },
                    { timeoutMs: 15_000 }
                  )
            })
          ),
          // Why: servers only persist local permutations; the desktop profile owns cross-host order after a cold load.
          window.api.ui.set({ manualRepoOrder })
        ])
        const results = reorder.requireReached(outcomes)
        if (results.some((result) => result.status === 'rejected')) {
          if (generation === latestReorderGeneration) {
            await get().fetchReposForAllHosts()
          }
          return
        }
        await reorder.recordAccepted()
      } catch (err) {
        console.error('Failed to reorder repos:', err)
        if (generation === latestReorderGeneration) {
          await get().fetchReposForAllHosts()
        }
      }
    }
  }
}
