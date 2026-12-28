import type { ProjectOrderFileState } from '../../../../../shared/project-order-file/canonical-project-order'
import { listedCanonicalOrder } from '@/store/repos/repo-base-order'

/** A web client has no order file: the order `repo.list` carries stands in for its change events. */
export function createWebProjectOrderEvents() {
  const listeners = new Set<(state: ProjectOrderFileState) => void>()
  let revision = 0

  return {
    publishListed(listing: object): void {
      const { canonicalProjectOrder: projects, canonicalProjectOrderActive: active = false } =
        listedCanonicalOrder(listing)
      if (!projects) {
        return
      }
      revision += 1
      const nextState: ProjectOrderFileState = {
        status: active ? 'ok' : 'missing',
        exists: active,
        projects,
        revision
      }
      for (const listener of listeners) {
        listener(nextState)
      }
    },
    subscribe(callback: (state: ProjectOrderFileState) => void): () => void {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    }
  }
}
