import type React from 'react'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { track } from '@/diagnostics/telemetry/telemetry'
import { buildImportedHookSettings } from '@/runtime/repo-hooks/setup-script-prompt'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SetupScriptImportCandidate } from '../../../../../shared/workspace-setup/setup-script-imports'
import { buildSetupScriptPromptActionTelemetry } from '../../../../../shared/workspace-setup/setup-script-telemetry'
import { showSavedInProjectSettingsToast } from './SetupScriptPromptToast'
import {
  markSetupScriptPromptSaved,
  type SetupScriptPromptState
} from './setup-script-prompt-render-state'
import { invalidateCachedSetupScriptPromptState } from './setup-script-prompt-inspection-cache'
import { translate } from '@/i18n/i18n'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { runWithFinally } from '@/lib/run-with-finally'
import type { appStoreActions } from '@/store/actions'

type SaveSetupCandidateInput = {
  candidate: SetupScriptImportCandidate
  hasSharedHooks: boolean
  actionPrefix: 'save_detected_setup' | 'import'
  editedBeforeSave?: boolean
}

export function useSaveSetupCandidate(deps: {
  activeRepo: Repo | null
  mountedRef: React.RefObject<boolean>
  openLocalCommandSettings: (
    repoId: string,
    hostId: ReturnType<typeof getRepoExecutionHostId>
  ) => void
  updateRepo: typeof appStoreActions.updateRepo
  setImportingRepoHostIdentity: React.Dispatch<React.SetStateAction<string | null>>
  setPromptState: React.Dispatch<React.SetStateAction<SetupScriptPromptState | null>>
}): (input: SaveSetupCandidateInput) => Promise<void> {
  const {
    activeRepo,
    mountedRef,
    openLocalCommandSettings,
    updateRepo,
    setImportingRepoHostIdentity,
    setPromptState
  } = deps

  return useCallback(
    async (input: SaveSetupCandidateInput) => {
      const { candidate, hasSharedHooks, actionPrefix, editedBeforeSave } = input
      if (!activeRepo) {
        return
      }
      const importedRepoHostIdentity = getRepoHostIdentity(activeRepo)
      const importedHostId = getRepoExecutionHostId(activeRepo)
      setImportingRepoHostIdentity(importedRepoHostIdentity)
      await runWithFinally(
        async () => {
          try {
            const importedRepoId = activeRepo.id
            const nextSettings = buildImportedHookSettings(activeRepo, candidate, hasSharedHooks)
            const didUpdate = await updateRepo(
              activeRepo.id,
              { hookSettings: nextSettings },
              { hostId: importedHostId }
            )
            if (!didUpdate) {
              track(
                'setup_script_prompt_action',
                buildSetupScriptPromptActionTelemetry({
                  action:
                    actionPrefix === 'save_detected_setup'
                      ? 'save_detected_setup_failed'
                      : 'import_failed',
                  candidate,
                  hasSharedHooks,
                  editedBeforeSave
                })
              )
              if (mountedRef.current) {
                toast.error(
                  translate(
                    'auto.components.sidebar.SetupScriptPromptCard.888b83bf78',
                    'Failed to save setup script'
                  )
                )
              }
              return
            }
            track(
              'setup_script_prompt_action',
              buildSetupScriptPromptActionTelemetry({
                action:
                  actionPrefix === 'save_detected_setup'
                    ? 'save_detected_setup_completed'
                    : 'import_completed',
                candidate,
                hasSharedHooks,
                editedBeforeSave
              })
            )
            invalidateCachedSetupScriptPromptState(importedRepoHostIdentity)
            if (actionPrefix === 'save_detected_setup') {
              if (mountedRef.current) {
                setPromptState((current) =>
                  markSetupScriptPromptSaved(current, importedRepoHostIdentity)
                )
                showSavedInProjectSettingsToast({
                  onOpenSettings: () => openLocalCommandSettings(importedRepoId, importedHostId),
                  description: translate(
                    'auto.components.sidebar.SetupScriptPromptCard.a49196d538',
                    'Runs when Orca creates a new worktree.'
                  )
                })
              }
              return
            }
            if (mountedRef.current) {
              setPromptState((current) =>
                markSetupScriptPromptSaved(current, importedRepoHostIdentity)
              )
              // Skipped fields were listed in the review dialog before saving; the toast only confirms.
              showSavedInProjectSettingsToast({
                onOpenSettings: () => openLocalCommandSettings(importedRepoId, importedHostId),
                description: translate(
                  'auto.components.sidebar.SetupScriptPromptCard.savedSetupCommand',
                  'Saved the setup command.'
                )
              })
            }
          } catch (error) {
            track(
              'setup_script_prompt_action',
              buildSetupScriptPromptActionTelemetry({
                action:
                  actionPrefix === 'save_detected_setup'
                    ? 'save_detected_setup_failed'
                    : 'import_failed',
                candidate,
                hasSharedHooks,
                editedBeforeSave
              })
            )
            console.warn('[setup-script-prompt] Failed to save setup script:', error)
            if (mountedRef.current) {
              toast.error(
                translate(
                  'auto.components.sidebar.SetupScriptPromptCard.888b83bf78',
                  'Failed to save setup script'
                )
              )
            }
          }
        },
        () => {
          if (mountedRef.current) {
            setImportingRepoHostIdentity((current) =>
              current === importedRepoHostIdentity ? null : current
            )
          }
        }
      )
    },
    [
      activeRepo,
      mountedRef,
      openLocalCommandSettings,
      setImportingRepoHostIdentity,
      setPromptState,
      updateRepo
    ]
  )
}
