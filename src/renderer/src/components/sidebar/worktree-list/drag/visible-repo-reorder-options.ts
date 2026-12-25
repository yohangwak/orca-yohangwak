import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getHeaderDragRepo } from '../../../../../../shared/sidebar-list/row-types'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'

/** Which repo rows are on screen, so a reorder leaves hidden ones in place. */
export function getVisibleRepoReorderOptions(
  rows: readonly HostSectionRow[]
): { visibleRepoRowIdentities: string[] } | undefined {
  const visibleRepoRowIdentities: string[] = []
  for (const row of rows) {
    const headerRepo = row.type === 'header' ? getHeaderDragRepo(row) : undefined
    if (headerRepo) {
      visibleRepoRowIdentities.push(getRepoRowIdentity(headerRepo))
    }
  }
  return visibleRepoRowIdentities.length > 0 ? { visibleRepoRowIdentities } : undefined
}
