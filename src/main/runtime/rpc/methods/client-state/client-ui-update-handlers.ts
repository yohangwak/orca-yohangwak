import {
  omitPairingLocalUiFields,
  type PairedUiState
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
import type { SettingsUpdate } from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import type { UiMutateOrcaHookTrust } from '../../../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import {
  withOrcaHookRepoAlwaysTrusted,
  withOrcaHookScriptConfirmed
} from '../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { assertTeamAllowsBots, botsBlockedByTeam } from '../../../../bots/bot-team-policy'
import { isHostOwnPhone } from '../../callers/host-own-phone'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

type SettingsUpdateParams = (typeof SettingsUpdate)['_output']
type UiMutateOrcaHookTrustParams = (typeof UiMutateOrcaHookTrust)['_output']

export function uiForCaller(
  state: PersistedUIState,
  context: Pick<RpcContext, 'clientKind' | 'pairedDeviceParentId'>
): PairedUiState & Pick<PersistedUIState, 'hideWorkspacesFromOtherDevices'> {
  const ui = omitPairingLocalUiFields(state)
  // Presence tells the phone this host shares the filter; older hosts omit it, preserving the phone's local value.
  return isHostOwnPhone(context)
    ? { ...ui, hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices === true }
    : ui
}

export async function handleSettingsUpdate(params: SettingsUpdateParams, context: RpcContext) {
  const { runtime, callerScope, clientKind, caller, plugin } = context
  // A person at a paired desktop app: never the orca CLI (this host's or a pairing's), a phone or a browser.
  if (
    PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.some((key) => params[key] !== undefined) &&
    !(
      callerScope?.kind === 'runtime-paired' &&
      !callerScope.browser &&
      context.caller?.kind === 'paired-device' &&
      isPersonCaller(context)
    )
  ) {
    throw new InvalidArgumentError('Change this setting from the Orca desktop app.')
  }
  if (
    (params.automaticAccountSwitching !== undefined ||
      params.experimentalAccountSwitching !== undefined ||
      params.pausedAccounts !== undefined) &&
    (clientKind === 'mobile' || plugin || isAgentRpcCaller(caller))
  ) {
    throw new Error('Change automatic account switching from Orca Settings on desktop.')
  }
  // The URL names the server that receives ORCA_GITEA_TOKEN, so only a person may repoint it.
  if (params.giteaApiBaseUrl !== undefined && (plugin || isAgentRpcCaller(caller))) {
    throw new InvalidArgumentError('Change the Gitea server URL from Orca Settings.')
  }
  // Redirecting the workspace root changes where host worktrees live, so only a person may change it.
  if (params.workspaceDir !== undefined && (plugin || isAgentRpcCaller(caller))) {
    throw new InvalidArgumentError('Change the workspace folder from Orca Settings.')
  }
  if (params.botsEnabled !== undefined) {
    assertTeamAllowsBots()
  }
  return {
    settings: await runtime.updateClientSettings(params),
    ...(botsBlockedByTeam() ? { botsBlockedByTeam: true } : {})
  }
}

export function handleUiMutateOrcaHookTrust(
  params: UiMutateOrcaHookTrustParams,
  context: RpcContext
) {
  if (context.plugin || !isPersonCaller(context)) {
    throw new InvalidArgumentError('Only a person can change orca.yaml hook trust.')
  }
  const current = context.runtime.getUIState().trustedOrcaHooks ?? {}
  let next = current
  if (params.action === 'confirm') {
    next = withOrcaHookScriptConfirmed(current, params.repoId, params.kind, params.contentHash)
  } else if (params.action === 'alwaysTrust') {
    next = withOrcaHookRepoAlwaysTrusted(current, params.repoId)
  } else if (params.repoId in current) {
    const updated = { ...current }
    delete updated[params.repoId]
    next = updated
  }
  const persisted =
    next === current
      ? context.runtime.getUIState()
      : context.runtime.updateUIState({ trustedOrcaHooks: next })
  return { ui: uiForCaller(persisted, context) }
}
