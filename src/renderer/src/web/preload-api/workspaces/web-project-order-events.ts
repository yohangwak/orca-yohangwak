import type { ProjectOrderFileState } from '../../../../../shared/project-order-file/canonical-project-order'

/** A web client has no order file: the order `repo.list` carries stands in for its change events. */
export function createWebProjectOrderEvents() {
  const listeners = new Set<(state: ProjectOrderFileState) => void>()
  let revision = 0

  return {
    publishListed(listing: object): void {
      if (!('canonicalProjectOrder' in listing) || !Array.isArray(listing.canonicalProjectOrder)) {
        return
      }
      const projects: readonly string[] = listing.canonicalProjectOrder
      revision += 1
      const nextState: ProjectOrderFileState = {
        status: projects.length > 0 ? 'ok' : 'missing',
        exists: projects.length > 0,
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
