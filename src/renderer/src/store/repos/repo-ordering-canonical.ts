import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  canonicalProjectOrdersEqual,
  extractCanonicalProjectOrderKeys,
  normalizeCanonicalProjectOrder
} from '../../../../shared/project-order-file/canonical-project-order'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getRepoRowIdentity } from './repo-host-identity'
import { splitRepoReorderByHost } from './repo-reorder-host-split'
import {
  applyRepoOrderPreservingCurrentRef,
  captureBaseRepoOrderIdentities,
  restoreBaseRepoOrder
} from './repo-base-order'
import type { RepoSlice } from './repo-state'

type RepoReorderHostGroup = ReturnType<typeof splitRepoReorderByHost>[number]

function resolveVisibleReposForFileOrder(
  nextRepos: readonly Repo[],
  visibleRepoRowIdentities: readonly string[] | undefined
): readonly Repo[] {
  if (!visibleRepoRowIdentities || visibleRepoRowIdentities.length === 0) {
    return nextRepos
  }
  const visibleIdentitySet = new Set(visibleRepoRowIdentities)
  const visible = nextRepos.filter((repo) => visibleIdentitySet.has(getRepoRowIdentity(repo)))
  return visible.length > 0 ? visible : nextRepos
}

function sameStringArray(left: readonly string[] | undefined, right: readonly string[]): boolean {
  if (!left || left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

export function createApplyCanonicalProjectOrderState(
  set: AppStoreSet
): RepoSlice['applyCanonicalProjectOrderState'] {
  return (fileState) => {
    const nextCanonical =
      fileState.status === 'ok' ? normalizeCanonicalProjectOrder(fileState.projects) : []
    const nextActive = fileState.exists && fileState.status === 'ok'
    set((s) => {
      if (fileState.revision < s.canonicalProjectOrderRevision) {
        return s
      }
      const baseOrderIdentities =
        s.baseRepoOrderIdentities.length > 0 || s.canonicalProjectOrder.length > 0
          ? s.baseRepoOrderIdentities
          : captureBaseRepoOrderIdentities(s.repos)
      const baseRepos = restoreBaseRepoOrder(s.repos, baseOrderIdentities)
      // Keep persisted manualRepoOrder untouched so offline-host entries and removal fallback stay intact.
      const nextRepos = applyRepoOrderPreservingCurrentRef(
        baseRepos,
        s.repos,
        s.manualRepoOrder,
        nextCanonical
      )
      const unchanged =
        s.canonicalProjectOrderActive === nextActive &&
        s.canonicalProjectOrderRevision === fileState.revision &&
        s.baseRepoOrderIdentities === baseOrderIdentities &&
        canonicalProjectOrdersEqual(s.canonicalProjectOrder, nextCanonical) &&
        nextRepos === s.repos
      if (unchanged) {
        return s
      }
      return {
        baseRepoOrderIdentities: baseOrderIdentities,
        canonicalProjectOrder: nextCanonical,
        canonicalProjectOrderActive: nextActive,
        canonicalProjectOrderRevision: fileState.revision,
        ...(nextRepos === s.repos ? {} : { repos: nextRepos })
      }
    })
  }
}

/** What one drag sends where: only hosts whose own permutation changed, plus the order file. */
export function createRepoReorderPlanner(get: AppStoreGet) {
  let latestAcceptedReorderGeneration = 0

  return (
    generation: number,
    previous: readonly Repo[],
    next: readonly Repo[],
    groups: readonly RepoReorderHostGroup[],
    options: { visibleRepoRowIdentities?: readonly string[] } | undefined
  ) => {
    const settings = get().settings
    const previousGroups = splitRepoReorderByHost(
      previous.map((repo) => repo.id),
      previous,
      settings
    )
    const previousOrderByHost = new Map(
      previousGroups.map((group) => [group.hostId, group.orderedIds])
    )
    // Why: an unrelated offline host must never block a local drag.
    const changedGroups = groups.filter(
      (group) => !sameStringArray(previousOrderByHost.get(group.hostId), group.orderedIds)
    )
    const visibleIdentitySet =
      options?.visibleRepoRowIdentities && options.visibleRepoRowIdentities.length > 0
        ? new Set(options.visibleRepoRowIdentities)
        : null
    const visibleOrderChangedHosts = new Set<string>()
    if (visibleIdentitySet) {
      const prevVisible = previous.filter((r) => visibleIdentitySet.has(getRepoRowIdentity(r)))
      const nextVisible = next.filter((r) => visibleIdentitySet.has(getRepoRowIdentity(r)))
      const prevVisibleByHost = new Map(
        splitRepoReorderByHost(
          prevVisible.map((r) => r.id),
          prevVisible,
          settings
        ).map((g) => [g.hostId, g.orderedIds])
      )
      for (const g of splitRepoReorderByHost(
        nextVisible.map((r) => r.id),
        nextVisible,
        settings
      )) {
        if (!sameStringArray(prevVisibleByHost.get(g.hostId), g.orderedIds)) {
          visibleOrderChangedHosts.add(g.hostId)
        }
      }
    }
    const webCanonicalKeys =
      isWebClientLocation() &&
      get().canonicalProjectOrderActive &&
      !window.api.repos.recordProjectOrderFile
        ? extractCanonicalProjectOrderKeys(
            resolveVisibleReposForFileOrder(next, options?.visibleRepoRowIdentities)
          )
        : undefined

    return {
      changedGroups,
      canonicalParams: webCanonicalKeys ? { canonicalOrderedKeys: webCanonicalKeys } : {},
      /** Replies of the reached hosts; throws for an unreachable host the user's drag depended on. */
      requireReached<T>(outcomes: readonly PromiseSettledResult<T>[]): T[] {
        const results: T[] = []
        for (let i = 0; i < outcomes.length; i += 1) {
          const outcome = outcomes[i]!
          const group = changedGroups[i]!
          if (outcome.status === 'fulfilled') {
            results.push(outcome.value)
          } else {
            // An offline host whose visible order did not change (only a hidden twin sharing a bare repo id shifted) must not block local drag persistence.
            const onlyHiddenTwinShifted =
              visibleIdentitySet !== null && !visibleOrderChangedHosts.has(group.hostId)
            if (onlyHiddenTwinShifted) {
              console.warn(
                `Skipped unreachable host ${group.hostId} during hidden-twin reorder:`,
                outcome.reason
              )
            } else {
              throw outcome.reason
            }
          }
        }
        return results
      },
      async recordAccepted(): Promise<void> {
        // Only skip writing an accepted drag if a newer drag was ALREADY accepted by hosts.
        if (generation < latestAcceptedReorderGeneration) {
          return
        }
        latestAcceptedReorderGeneration = generation
        // Only write ~/.orca/project-order.json after hosts accept this drag and only when the opt-in file is active.
        if (get().canonicalProjectOrderActive && window.api.repos.recordProjectOrderFile) {
          const visibleRepos = resolveVisibleReposForFileOrder(
            next,
            options?.visibleRepoRowIdentities
          )
          const canonicalKeys = extractCanonicalProjectOrderKeys(visibleRepos)
          const recordedFile = await window.api.repos
            .recordProjectOrderFile({ orderedKeys: canonicalKeys })
            .catch(() => null)
          if (recordedFile) {
            // Rely on monotonic file revision rather than drag generation so a committed write still reconciles after a later rejected drag.
            get().applyCanonicalProjectOrderState(recordedFile)
          }
        }
      }
    }
  }
}
