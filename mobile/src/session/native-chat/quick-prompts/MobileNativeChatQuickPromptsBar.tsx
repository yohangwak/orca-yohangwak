import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { Alert, Pressable, ScrollView, Text, View, type TextInputInstance } from 'react-native'
import { useClipboardReader, useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { triggerSelection } from '../../../platform/haptics/haptics'
import { pressedStyle, radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import {
  renderMobileQuickPromptTemplate,
  type MobileQuickPromptItem
} from './mobile-quick-prompts-model'
import { useMobileQuickPrompts } from './mobile-quick-prompts-context'

const SAME_CHIP_COOLDOWN_MS = 1500
const ANY_SEND_COOLDOWN_MS = 500
const CONFIRM_ALERT_DEBOUNCE_MS = 800

function appendDraftText(current: string, insertion: string): string {
  if (!current.trim()) {
    return insertion
  }
  const sep = current.endsWith('\n') || current.endsWith(' ') ? '' : '\n'
  return `${current}${sep}${insertion}`
}

function resolveToneAccent(
  tone: string,
  colors: ReturnType<typeof useMobileColors>
): string | null {
  switch (tone) {
    case 'accent':
      return colors.accentBlue
    case 'success':
      return colors.statusGreen
    case 'warning':
      return colors.statusAmber
    case 'danger':
      return colors.statusRed
    default:
      return /^#[0-9a-fA-F]{6}$/.test(tone) ? tone : null
  }
}

export function MobileNativeChatQuickPromptsBar({
  value,
  onChangeText,
  onSend,
  fieldRef,
  canSend,
  editSession
}: {
  value: string
  onChangeText: (text: string) => void
  onSend: (text: string) => Promise<boolean>
  fieldRef: RefObject<TextInputInstance | null>
  canSend: boolean
  editSession?: object
}): React.JSX.Element | null {
  const data = useMobileQuickPrompts()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const clipboardReader = useClipboardReader()
  const clipboardWriter = useClipboardWriter()
  const sendingIdRef = useRef<string | null>(null)
  const lastSendRef = useRef<{ id: string; at: number; notified: boolean } | null>(null)
  const lastConfirmAlertRef = useRef<{ id: string; at: number } | null>(null)
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  const [sendingId, setSendingId] = useState<string | null>(null)
  const [cooldownChipId, setCooldownChipId] = useState<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current)
        cooldownTimerRef.current = null
      }
    }
  }, [])

  const isBlockedByCooldown = useCallback(
    (item: MobileQuickPromptItem): boolean => {
      const last = lastSendRef.current
      if (!last) {
        return false
      }
      const elapsed = Date.now() - last.at
      if (last.id === item.id && elapsed < SAME_CHIP_COOLDOWN_MS) {
        if (!last.notified) {
          last.notified = true
          data?.onToast(`Already sent: ${item.label}`, 1200)
        }
        return true
      }
      return last.id !== item.id && elapsed < ANY_SEND_COOLDOWN_MS
    },
    [data]
  )

  const markSendAccepted = useCallback((itemId: string) => {
    lastSendRef.current = { id: itemId, at: Date.now(), notified: false }
    if (!mountedRef.current) {
      return
    }
    setCooldownChipId(itemId)
    if (cooldownTimerRef.current) {
      clearTimeout(cooldownTimerRef.current)
    }
    cooldownTimerRef.current = setTimeout(() => {
      cooldownTimerRef.current = null
      if (mountedRef.current) {
        setCooldownChipId((prev) => (prev === itemId ? null : prev))
      }
    }, SAME_CHIP_COOLDOWN_MS)
  }, [])

  const dispatchSend = useCallback(
    async (item: MobileQuickPromptItem, rendered: string, alreadyLocked: boolean) => {
      if (!alreadyLocked) {
        if (sendingIdRef.current !== null || isBlockedByCooldown(item)) {
          return
        }
        sendingIdRef.current = item.id
        if (mountedRef.current) {
          setSendingId(item.id)
        }
      }
      try {
        triggerSelection()
        const accepted = await onSend(rendered)
        if (accepted) {
          markSendAccepted(item.id)
          return
        }
        onChangeText(appendDraftText(value, rendered))
        fieldRef.current?.focus()
      } finally {
        if (sendingIdRef.current === item.id) {
          sendingIdRef.current = null
        }
        if (mountedRef.current) {
          setSendingId((prev) => (prev === item.id ? null : prev))
        }
      }
    },
    [fieldRef, isBlockedByCooldown, markSendAccepted, onChangeText, onSend, value]
  )

  const runPrompt = useCallback(
    async (item: MobileQuickPromptItem, forceInsert: boolean) => {
      if (!data) {
        return
      }
      const willSend = !forceInsert && item.mode === 'send' && !data.composeOnlyMode && canSend
      if (willSend) {
        if (sendingIdRef.current !== null || isBlockedByCooldown(item)) {
          return
        }
        sendingIdRef.current = item.id
        if (!item.confirm && mountedRef.current) {
          setSendingId(item.id)
        }
      }

      let handedOffLock = false
      try {
        let clipboard = ''
        if (item.text.includes('{{clipboard}}')) {
          try {
            clipboard = (await clipboardReader.readText()) ?? ''
          } catch {
            clipboard = ''
          }
        }
        const rendered = renderMobileQuickPromptTemplate(item.text, {
          branch: data.branch,
          workspace: data.workspaceName,
          clipboard
        })
        if (!rendered.trim()) {
          return
        }

        if (!forceInsert && item.mode === 'copy') {
          triggerSelection()
          try {
            await clipboardWriter.writeText(rendered)
            data.onToast(`Copied: ${item.label}`, 1600)
          } catch {
            data.onToast('Could not copy prompt', 2000)
          }
          return
        }

        if (willSend) {
          if (item.confirm) {
            if (sendingIdRef.current === item.id) {
              sendingIdRef.current = null
            }
            const now = Date.now()
            const lastAlert = lastConfirmAlertRef.current
            if (
              lastAlert &&
              lastAlert.id === item.id &&
              now - lastAlert.at < CONFIRM_ALERT_DEBOUNCE_MS
            ) {
              return
            }
            lastConfirmAlertRef.current = { id: item.id, at: now }
            const preview = rendered.length > 140 ? `${rendered.slice(0, 140)}…` : rendered
            Alert.alert(item.label, preview, [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Send', onPress: () => void dispatchSend(item, rendered, false) }
            ])
            return
          }
          handedOffLock = true
          await dispatchSend(item, rendered, true)
          return
        }

        triggerSelection()
        onChangeText(appendDraftText(value, rendered))
        fieldRef.current?.focus()
      } finally {
        if (willSend && !handedOffLock) {
          if (sendingIdRef.current === item.id) {
            sendingIdRef.current = null
          }
          if (mountedRef.current) {
            setSendingId((prev) => (prev === item.id ? null : prev))
          }
        }
      }
    },
    [
      canSend,
      clipboardReader,
      clipboardWriter,
      data,
      dispatchSend,
      fieldRef,
      isBlockedByCooldown,
      onChangeText,
      value
    ]
  )

  if (editSession || !data || data.prompts.length === 0) {
    return null
  }

  return (
    <View style={styles.wrapper} testID="native-chat-quick-prompts-bar">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.row}
      >
        {data.prompts.map((item) => {
          const accent = resolveToneAccent(item.tone, colors)
          const isSending = sendingId === item.id
          const isOtherBusy =
            sendingId !== null &&
            !isSending &&
            item.mode === 'send' &&
            !data.composeOnlyMode &&
            canSend
          const isCoolingDown = !isSending && cooldownChipId === item.id
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              accessibilityState={{ busy: isSending }}
              onPress={() => void runPrompt(item, false)}
              onLongPress={() => void runPrompt(item, true)}
              style={({ pressed }) => [
                styles.chip,
                accent ? { borderColor: accent } : null,
                isSending && styles.chipSending,
                isOtherBusy && styles.chipBusyOther,
                isCoolingDown && styles.chipCooldown,
                pressed && !isSending && !isOtherBusy && pressedStyle
              ]}
            >
              {item.icon ? <Text style={styles.icon}>{item.icon}</Text> : null}
              <Text style={styles.label} numberOfLines={1}>
                {item.label}
              </Text>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  wrapper: {
    marginBottom: spacing.sm + spacing.xxs
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: 2
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.composerSurface,
    borderWidth: 1,
    borderColor: colors.composerBorder,
    maxWidth: 180
  },
  chipSending: {
    opacity: 0.45
  },
  chipBusyOther: {
    opacity: 0.72
  },
  chipCooldown: {
    opacity: 0.65
  },
  icon: {
    fontSize: 12
  },
  label: {
    ...type.meta,
    fontWeight: '500',
    color: colors.textPrimary,
    flexShrink: 1
  }
}))
