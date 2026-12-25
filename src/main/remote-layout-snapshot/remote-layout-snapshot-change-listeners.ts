/** `worktreeId` is null when a whole environment's census replaced its entry. */
export type RemoteLayoutSnapshotChangeListener = (
  environmentId: string,
  worktreeId: string | null
) => void

export type RemoteLayoutSnapshotChangeHolder = {
  changeListeners?: Set<RemoteLayoutSnapshotChangeListener>
}

export function subscribeSnapshotChange(
  holder: RemoteLayoutSnapshotChangeHolder,
  listener: RemoteLayoutSnapshotChangeListener
): () => void {
  const changeListeners = (holder.changeListeners ??= new Set())
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

export function notifySnapshotChange(
  holder: RemoteLayoutSnapshotChangeHolder,
  environmentId: string,
  worktreeId: string | null
): void {
  for (const listener of holder.changeListeners ?? []) {
    try {
      listener(environmentId, worktreeId)
    } catch {
      // One observer's failure must not stop the others or the recorder.
    }
  }
}
