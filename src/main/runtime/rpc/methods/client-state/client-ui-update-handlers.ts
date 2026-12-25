import {
  omitPairingLocalUiFields,
  type PairedUiState
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
import type { SettingsUpdate } from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import type { UiMutateOrcaHookTrustParams } from '../../../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import { assertTeamAllowsBots, botsBlockedByTeam } from '../../../../bots/access/bot-team-policy'
import { omitChatNamingForNonDesktopCaller } from '../../../client/settings/runtime-client-settings-shape'
import { isHostOwnPhone } from '../../callers/host-own-phone'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

type SettingsUpdateParams = (typeof SettingsUpdate)['_output']

const isPairedDesktopPerson = (ctx: RpcContext): boolean =>
  ctx.callerScope?.kind === 'runtime-paired' &&
  !ctx.callerScope.browser &&
  ctx.caller?.kind === 'paired-device' &&
  isPersonCaller(ctx)

export const projectSettingsForCaller = <T extends { chatNaming?: unknown }>(
  settings: T,
  ctx: RpcContext
): T => (isPairedDesktopPerson(ctx) ? settings : omitChatNamingForNonDesktopCaller(settings))

export function uiForCaller(
  state: PersistedUIState,
  context: Pick<RpcContext, 'clientKind' | 'pairedDeviceParentId' | 'runtime'>
): PairedUiState & Pick<PersistedUIState, 'hideWorkspacesFromOtherDevices'> {
  const committedState: PersistedUIState = {
    ...state,
    trustedOrcaHooks:
      context.runtime.getCommittedTrustedOrcaHooks?.() ?? state.trustedOrcaHooks ?? {}
  }
  const ui = omitPairingLocalUiFields(committedState)
  // Presence tells the phone this host shares the filter; older hosts omit it, preserving the phone's local value.
  return isHostOwnPhone(context)
    ? { ...ui, hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices === true }
    : ui
}

export async function handleSettingsUpdate(params: SettingsUpdateParams, context: RpcContext) {
  const { runtime, clientKind, caller, plugin } = context
  // A person at a paired desktop app: never the orca CLI (this host's or a pairing's), a phone or a browser.
  if (
    (PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.some((key) => params[key] !== undefined) ||
      params.chatNaming !== undefined) &&
    !isPairedDesktopPerson(context)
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
    settings: projectSettingsForCaller(await runtime.updateClientSettings(params), context),
    ...(botsBlockedByTeam() ? { botsBlockedByTeam: true } : {})
  }
}

export async function handleUiMutateOrcaHookTrust(
  params: UiMutateOrcaHookTrustParams,
  context: RpcContext
) {
  if (context.plugin || !isPersonCaller(context)) {
    throw new InvalidArgumentError('Only a person can change orca.yaml hook trust.')
  }
  const persisted = await context.runtime.clientUi.mutateHookTrust(params)
  return { ui: uiForCaller(persisted, context) }
}
