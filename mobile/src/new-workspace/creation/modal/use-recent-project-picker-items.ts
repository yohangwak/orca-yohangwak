import { useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import {
  buildNewWorkspaceProjectOptions,
  orderNewWorkspaceProjectsByIds,
  orderNewWorkspaceProjectsByRecentActivity,
  type NewWorkspaceProjectActivity
} from '../../source-selection/presentation/new-workspace-project-targets'

// Why: the order is read as the picker opens and held, later arrivals added as first seen, so rows don't shuffle.
export function useRecentProjectPickerItems(params: {
  repos: readonly MobileWorkspaceRepo[]
  selectedRepo: MobileWorkspaceRepo | null
  preferredProjectHostId: ExecutionHostId | null | undefined
  t: Translate
  projectDrawerOpen: boolean
  projectActivity: readonly NewWorkspaceProjectActivity[] | undefined
}) {
  const { repos, selectedRepo, preferredProjectHostId, t, projectDrawerOpen, projectActivity } =
    params
  const projectOptions = useMemo(
    () => buildNewWorkspaceProjectOptions(repos, preferredProjectHostId, t),
    [preferredProjectHostId, repos, t]
  )
  const [wasProjectDrawerOpen, setWasProjectDrawerOpen] = useState(false)
  const [projectOrder, setProjectOrder] = useState<readonly string[]>([])
  if (projectDrawerOpen !== wasProjectDrawerOpen) {
    setWasProjectDrawerOpen(projectDrawerOpen)
    if (projectDrawerOpen) {
      setProjectOrder(
        orderNewWorkspaceProjectsByRecentActivity(projectOptions, repos, projectActivity ?? []).map(
          (project) => project.id
        )
      )
    }
  } else if (projectDrawerOpen) {
    const heldIds = new Set(projectOrder)
    const arrivedIds = projectOptions.map((project) => project.id).filter((id) => !heldIds.has(id))
    if (arrivedIds.length > 0) {
      setProjectOrder([...projectOrder, ...arrivedIds])
    }
  }
  const projectPickerItems = useMemo(
    () => orderNewWorkspaceProjectsByIds(projectOptions, projectOrder),
    [projectOptions, projectOrder]
  )
  const selectedProjectId = selectedRepo ? getProjectIdentityKey(selectedRepo) : null
  const selectedProject =
    projectPickerItems.find((project) => project.id === selectedProjectId) ?? null
  return { projectPickerItems, selectedProjectId, selectedProject }
}
