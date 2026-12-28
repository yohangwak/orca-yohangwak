import type { Repo } from '../../../../shared/repository/repo-types'
import type { ManualRepoOrderEntry } from '../../../../shared/ui-chrome/ui-chrome-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import {
  applyRepoOrder,
  canonicalProjectOrdersEqual,
  normalizeCanonicalProjectOrder
} from '../../../../shared/project-order-file/canonical-project-order'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AppState } from '../types'
import { getRepoRowIdentity } from './repo-host-identity'
import type { FetchedRepoCatalog } from './repo-catalog-merge'

export function captureBaseRepoOrderIdentities(repos: readonly Repo[]): readonly string[] {
  return repos.map(getRepoRowIdentity)
}

export function restoreBaseRepoOrder(
  repos: readonly Repo[],
  baseOrderIdentities: readonly string[] | undefined
): readonly Repo[] {
  if (!baseOrderIdentities?.length || repos.length <= 1) {
    return repos
  }
  const rankByIdentity = new Map<string, number>()
  for (let i = 0; i < baseOrderIdentities.length; i += 1) {
    rankByIdentity.set(baseOrderIdentities[i]!, i)
  }
  const ordered = repos
    .map((repo, index) => ({
      repo,
      index,
      rank: rankByIdentity.get(getRepoRowIdentity(repo))
    }))
    .sort((a, b) => {
      if (a.rank === undefined && b.rank === undefined) {
        return a.index - b.index
      }
      if (a.rank === undefined) {
        return 1
      }
      if (b.rank === undefined) {
        return -1
      }
      return a.rank - b.rank || a.index - b.index
    })
    .map(({ repo }) => repo)
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i] !== repos[i]) {
      return ordered
    }
  }
  return repos
}

export function preserveRepoArrayReference(
  candidate: readonly Repo[],
  current: readonly Repo[]
): readonly Repo[] {
  if (candidate === current) {
    return current
  }
  if (candidate.length !== current.length) {
    return candidate
  }
  for (let i = 0; i < candidate.length; i += 1) {
    if (candidate[i] !== current[i]) {
      return candidate
    }
  }
  return current
}

export function applyServerBaseOrderForHost(
  mergedRepos: readonly Repo[],
  fetchedHostRepos: readonly Repo[],
  hostId: string
): readonly Repo[] {
  const rankByIdentity = new Map<string, number>()
  for (let i = 0; i < fetchedHostRepos.length; i += 1) {
    rankByIdentity.set(getRepoRowIdentity(fetchedHostRepos[i]!), i)
  }
  if (rankByIdentity.size <= 1) {
    return mergedRepos
  }
  const hostReposInServerOrder = mergedRepos
    .filter((repo) => getRepoExecutionHostId(repo) === hostId)
    .map((repo, index) => ({
      repo,
      index,
      rank: rankByIdentity.get(getRepoRowIdentity(repo))
    }))
    .sort((a, b) => {
      if (a.rank === undefined && b.rank === undefined) {
        return a.index - b.index
      }
      if (a.rank === undefined) {
        return 1
      }
      if (b.rank === undefined) {
        return -1
      }
      return a.rank - b.rank || a.index - b.index
    })
    .map(({ repo }) => repo)
  let cursor = 0
  const reordered = mergedRepos.map((repo) =>
    getRepoExecutionHostId(repo) === hostId ? hostReposInServerOrder[cursor++]! : repo
  )
  return preserveRepoArrayReference(reordered, mergedRepos)
}

export function applyRepoOrderPreservingCurrentRef(
  baseRepos: readonly Repo[],
  currentRepos: readonly Repo[],
  manualOrder: readonly ManualRepoOrderEntry[] | null | undefined,
  canonicalOrder: readonly string[] | null | undefined
): readonly Repo[] {
  return preserveRepoArrayReference(
    applyRepoOrder(baseRepos, manualOrder, canonicalOrder),
    currentRepos
  )
}

type RepoOrderState = {
  repos: readonly Repo[]
  baseRepoOrderIdentities: readonly string[]
  manualRepoOrder: readonly ManualRepoOrderEntry[] | null | undefined
  canonicalProjectOrder: readonly string[] | null | undefined
}

type OrderedRepos = { repos: readonly Repo[]; baseRepoOrderIdentities: readonly string[] }

/** Lays the manual and file orders over rows that are already in base order. */
export function overlayRepoOrder(
  baseRepos: readonly Repo[],
  state: Omit<RepoOrderState, 'baseRepoOrderIdentities'>
): OrderedRepos {
  return {
    repos: applyRepoOrderPreservingCurrentRef(
      baseRepos,
      state.repos,
      state.manualRepoOrder,
      state.canonicalProjectOrder
    ),
    baseRepoOrderIdentities: captureBaseRepoOrderIdentities(baseRepos)
  }
}

export function projectUpdatedReposWithBaseOrder(
  nextRepos: readonly Repo[],
  state: RepoOrderState
): OrderedRepos {
  return overlayRepoOrder(restoreBaseRepoOrder(nextRepos, state.baseRepoOrderIdentities), state)
}

/** An added row replaces its same-host row in base order, else goes last. */
export function placeAddedRepo(state: RepoOrderState, repo: Repo): OrderedRepos {
  const baseRepos = restoreBaseRepoOrder(state.repos, state.baseRepoOrderIdentities)
  const identity = getRepoHostIdentity(repo)
  const existing = baseRepos.find((r) => getRepoHostIdentity(r) === identity)
  return overlayRepoOrder(
    existing ? baseRepos.map((r) => (r === existing ? repo : r)) : [...baseRepos, repo],
    state
  )
}

/** Orders a fetched catalog; a web client also follows the server's file order, else its row order. */
export function orderFetchedCatalogRepos(
  reconciledRepos: readonly Repo[],
  catalog: Pick<
    FetchedRepoCatalog,
    'repos' | 'canonicalProjectOrder' | 'canonicalProjectOrderActive'
  >,
  fetchedHostId: ExecutionHostId,
  state: Omit<RepoOrderState, 'baseRepoOrderIdentities' | 'canonicalProjectOrder'> &
    Pick<AppState, 'canonicalProjectOrder' | 'canonicalProjectOrderActive'>
): {
  repos: readonly Repo[]
  orderState: Pick<AppState, 'baseRepoOrderIdentities'> &
    Partial<Pick<AppState, 'canonicalProjectOrder' | 'canonicalProjectOrderActive'>>
} {
  const web = isWebClientLocation()
  const webCanonical =
    web && catalog.canonicalProjectOrder !== undefined
      ? normalizeCanonicalProjectOrder(catalog.canonicalProjectOrder)
      : null
  const webActive = catalog.canonicalProjectOrderActive ?? false
  const effectiveCanonical = webCanonical ?? state.canonicalProjectOrder
  const serverBaseHostId =
    web && catalog.repos.length > 0 ? getRepoExecutionHostId(catalog.repos[0]!) : fetchedHostId
  const baseRepos =
    web && effectiveCanonical.length === 0
      ? applyServerBaseOrderForHost(reconciledRepos, catalog.repos, serverBaseHostId)
      : reconciledRepos
  const { repos, baseRepoOrderIdentities } = overlayRepoOrder(baseRepos, {
    repos: state.repos,
    manualRepoOrder: state.manualRepoOrder,
    canonicalProjectOrder: effectiveCanonical
  })
  return {
    repos,
    orderState: {
      baseRepoOrderIdentities,
      ...(webCanonical !== null &&
      (state.canonicalProjectOrderActive !== webActive ||
        !canonicalProjectOrdersEqual(state.canonicalProjectOrder, webCanonical))
        ? {
            canonicalProjectOrder: webCanonical,
            canonicalProjectOrderActive: webActive
          }
        : {})
    }
  }
}

/** The file order a `repo.list` answer carries, if the server sent one. */
export function listedCanonicalOrder(listing: object): {
  canonicalProjectOrder?: readonly string[]
  canonicalProjectOrderActive?: boolean
} {
  if (!('canonicalProjectOrder' in listing) || !Array.isArray(listing.canonicalProjectOrder)) {
    return {}
  }
  return {
    canonicalProjectOrder: listing.canonicalProjectOrder,
    // An empty file counts as active, so a web drag can seed it; older hosts send only the list.
    canonicalProjectOrderActive:
      'canonicalProjectOrderActive' in listing
        ? listing.canonicalProjectOrderActive === true
        : listing.canonicalProjectOrder.length > 0
  }
}
