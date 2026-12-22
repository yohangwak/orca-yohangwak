import type { ReactNode, RefObject } from 'react'
import { View, type HostInstance, type TextInputInstance } from 'react-native'
import type { NativeChatSendFollowUp } from '../../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { composerInputStylesSheet as inputStylesSheet } from '../../../../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { useMobileNativeChatPickerPresentation } from '../../input/session-options/use-mobile-native-chat-picker-presentation'
import { MobileNativeChatComposerAttachButton } from '../attachments/MobileNativeChatComposerAttachButton'
import type { mobileNativeChatComposerModes } from '../commands/mobile-native-chat-composer-modes'
import type { MobileNativeChatSendIntent } from '../delivery/mobile-native-chat-send'
import { MobileNativeChatComposerSendSlot } from '../delivery/MobileNativeChatComposerSendSlot'
import { MobileNativeChatComposerMic } from '../dictation/MobileNativeChatComposerMic'
import { MobileNativeChatDictationLeading } from '../dictation/MobileNativeChatDictationLeading'
import type { MobileNativeChatSteerHead } from '../menus/use-mobile-native-chat-composer-tray'
import type { MobileNativeChatComposerProps as Props } from '../mobile-native-chat-composer-props'
import { mobileNativeChatComposerStylesSheet as stylesSheet } from './mobile-native-chat-composer-styles'
import { MobileNativeChatComposerModeRow } from './MobileNativeChatComposerModeRow'
import { MobileNativeChatEditActions } from './MobileNativeChatEditActions'
import type { MobileNativeChatSteerChordPreview } from './use-mobile-native-chat-steer-chord-preview'

export function MobileNativeChatComposerActionRow({
  composerProps,
  collapsed,
  collapseFade,
  onSlotWidth,
  modes,
  pickerState,
  menu,
  goalChip,
  attachmentCount,
  canSend,
  sending,
  filesUploading,
  micLive,
  followUp,
  steerChord,
  headChord,
  focused,
  fieldRef,
  cancelRef,
  onSend
}: {
  composerProps: Props
  collapsed: boolean
  collapseFade: object | null
  onSlotWidth: (width: number) => void
  modes: ReturnType<typeof mobileNativeChatComposerModes>
  pickerState: ReturnType<typeof useMobileNativeChatPickerPresentation>
  menu: {
    openFileMenu: () => void
    openSlashMenu: (kind: 'skill' | 'command') => void
    skillCount: number
  }
  goalChip: ReactNode
  attachmentCount: number
  canSend: boolean
  sending: boolean
  filesUploading: boolean
  micLive: boolean
  followUp: NativeChatSendFollowUp | null
  steerChord: MobileNativeChatSteerChordPreview
  headChord: MobileNativeChatSteerHead | undefined
  focused: boolean
  fieldRef: RefObject<TextInputInstance | null>
  cancelRef: RefObject<HostInstance | null>
  onSend: (intent?: MobileNativeChatSendIntent, keepFocus?: boolean) => void
}): React.JSX.Element {
  const {
    roomReplies,
    draftScopeKey,
    editSession,
    value,
    agent = null,
    structured = null,
    sessionOptions,
    onAttachImage,
    isAttaching = false,
    onMicPress,
    micActive = false,
    micStarting,
    micProcessing,
    dictationMode,
    onMicPressIn,
    onMicPressOut,
    disabled = false,
    offline = false,
    sendDisabled = false,
    stop = null
  } = composerProps
  const inputStyles = useThemedStyles(inputStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const mic = onMicPress ? (
    <MobileNativeChatComposerMic
      {...{ onMicPress, micActive, micStarting, micProcessing, dictationMode }}
      {...{ onMicPressIn, onMicPressOut, cancelRef }}
      targetScope={draftScopeKey}
      disabled={disabled || offline}
      filled
    />
  ) : null

  return (
    <View
      style={[inputStyles.actionRow, collapsed && styles.pillActionRow]}
      testID="native-chat-composer-actions"
    >
      <MobileNativeChatDictationLeading {...{ micActive, micStarting, micProcessing, cancelRef }}>
        <MobileNativeChatComposerAttachButton
          onAttachImage={onAttachImage}
          onAttachFiles={structured?.onAttachFiles}
          structured={structured !== null}
          isAttaching={isAttaching}
          disabled={disabled || offline}
          menu={menu}
          plan={modes.plan}
          onGoal={modes.onGoal}
        />
        {collapsed ? null : (
          <MobileNativeChatComposerModeRow
            fade={collapseFade}
            {...{ roomReplies, sessionOptions, focused, fieldRef }}
            title={tuiAgentDisplayName(agent ?? '') ?? undefined}
            context={modes.context}
            sendInFlight={sending || isAttaching}
            picker={pickerState}
            goalChip={goalChip}
          />
        )}
      </MobileNativeChatDictationLeading>
      {editSession ? mic : null}
      {editSession ? (
        <MobileNativeChatEditActions
          canSave={canSend}
          saving={sending}
          onCancel={editSession.cancel}
          onSave={() => onSend()}
        />
      ) : (
        <MobileNativeChatComposerSendSlot
          {...{ value, draftScopeKey, attachmentCount, followUp, canSend, sending, stop }}
          {...{ mic, micLive, sendDisabled, steerChord, steerHead: headChord }}
          attaching={isAttaching || filesUploading || micLive}
          onSend={onSend}
          onWidth={onSlotWidth}
        />
      )}
    </View>
  )
}
