import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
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
const CONFIRM_ALERT_DEBOUNCE_MS = 800

function addToIdSet(prev: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (prev.has(id)) {
    return prev
  }
  const next = new Set(prev)
  next.add(id)
  return next
}

function removeFromIdSet(prev: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!prev.has(id)) {
    return prev
  }
  const next = new Set(prev)
  next.delete(id)
  return next
}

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
  const inFlightIdsRef = useRef<Set<string>>(new Set())
  const recentSendsRef = useRef<Map<string, { at: number; notified: boolean }>>(new Map())
  const lastConfirmAlertRef = useRef<{ id: string; at: number } | null>(null)
  const cooldownTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const sendQueueRef = useRef<Promise<void>>(Promise.resolve())
  const valueRef = useRef(value)
  const onChangeTextRef = useRef(onChangeText)
  const mountedRef = useRef(true)
  const [sendingIds, setSendingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [cooldownChipIds, setCooldownChipIds] = useState<ReadonlySet<string>>(() => new Set())

  useLayoutEffect(() => {
    valueRef.current = value
    onChangeTextRef.current = onChangeText
  }, [onChangeText, value])

  useEffect(() => {
    mountedRef.current = true
    const cooldownTimers = cooldownTimersRef.current
    return () => {
      mountedRef.current = false
      for (const timer of cooldownTimers.values()) {
        clearTimeout(timer)
      }
      cooldownTimers.clear()
    }
  }, [])

  const isBlockedByCooldown = useCallback(
    (item: MobileQuickPromptItem): boolean => {
      const recent = recentSendsRef.current.get(item.id)
      if (!recent) {
        return false
      }
      const elapsed = Date.now() - recent.at
      if (elapsed < SAME_CHIP_COOLDOWN_MS) {
        if (!recent.notified) {
          recent.notified = true
          data?.onToast(`Already sent: ${item.label}`, 1200)
        }
        return true
      }
      recentSendsRef.current.delete(item.id)
      return false
    },
    [data]
  )

  const markSendAccepted = useCallback((itemId: string) => {
    const sentAt = Date.now()
    recentSendsRef.current.set(itemId, { at: sentAt, notified: false })
    if (!mountedRef.current) {
      return
    }
    setCooldownChipIds((prev) => addToIdSet(prev, itemId))
    const prevTimer = cooldownTimersRef.current.get(itemId)
    if (prevTimer) {
      clearTimeout(prevTimer)
    }
    const timer = setTimeout(() => {
      cooldownTimersRef.current.delete(itemId)
      const entry = recentSendsRef.current.get(itemId)
      if (entry && entry.at === sentAt) {
        recentSendsRef.current.delete(itemId)
      }
      if (mountedRef.current) {
        setCooldownChipIds((prev) => removeFromIdSet(prev, itemId))
      }
    }, SAME_CHIP_COOLDOWN_MS)
    cooldownTimersRef.current.set(itemId, timer)
  }, [])

  const enqueueSend = useCallback(
    (
      item: MobileQuickPromptItem,
      sendAtTap: (text: string) => Promise<boolean>,
      resolveRendered: () => string | Promise<string>
    ) => {
      const run = async (): Promise<void> => {
        try {
          if (!mountedRef.current) {
            return
          }
          const rendered = await resolveRendered()
          if (!mountedRef.current || !rendered.trim()) {
            return
          }
          const accepted = await sendAtTap(rendered)
          if (accepted) {
            markSendAccepted(item.id)
            return
          }
          if (!mountedRef.current) {
            return
          }
          const nextValue = appendDraftText(valueRef.current, rendered)
          valueRef.current = nextValue
          onChangeTextRef.current(nextValue)
          fieldRef.current?.focus()
        } catch {
          // Send failures are surfaced by onSend's own error reporter.
        } finally {
          inFlightIdsRef.current.delete(item.id)
          if (mountedRef.current) {
            setSendingIds((prev) => removeFromIdSet(prev, item.id))
          }
        }
      }
      sendQueueRef.current = sendQueueRef.current.then(run, run)
    },
    [fieldRef, markSendAccepted]
  )

  const dispatchConfirmedSend = useCallback(
    (
      item: MobileQuickPromptItem,
      sendAtTap: (text: string) => Promise<boolean>,
      rendered: string
    ) => {
      if (inFlightIdsRef.current.has(item.id) || isBlockedByCooldown(item)) {
        return
      }
      inFlightIdsRef.current.add(item.id)
      if (mountedRef.current) {
        setSendingIds((prev) => addToIdSet(prev, item.id))
      }
      triggerSelection()
      enqueueSend(item, sendAtTap, () => rendered)
    },
    [enqueueSend, isBlockedByCooldown]
  )

  const renderPromptText = useCallback(
    async (item: MobileQuickPromptItem): Promise<string> => {
      if (!data) {
        return ''
      }
      let clipboard = ''
      if (item.text.includes('{{clipboard}}')) {
        try {
          clipboard = (await clipboardReader.readText()) ?? ''
        } catch {
          clipboard = ''
        }
      }
      return renderMobileQuickPromptTemplate(item.text, {
        branch: data.branch,
        workspace: data.workspaceName,
        clipboard
      })
    },
    [clipboardReader, data]
  )

  const runPrompt = useCallback(
    async (item: MobileQuickPromptItem, forceInsert: boolean) => {
      if (!data) {
        return
      }
      const willSend = !forceInsert && item.mode === 'send' && !data.composeOnlyMode && canSend
      if (willSend) {
        if (inFlightIdsRef.current.has(item.id) || isBlockedByCooldown(item)) {
          return
        }
        const sendAtTap = onSend
        if (!item.confirm) {
          if (!item.text.includes('{{clipboard}}')) {
            const rendered = renderMobileQuickPromptTemplate(item.text, {
              branch: data.branch,
              workspace: data.workspaceName,
              clipboard: ''
            })
            if (!rendered.trim()) {
              return
            }
            inFlightIdsRef.current.add(item.id)
            if (mountedRef.current) {
              setSendingIds((prev) => addToIdSet(prev, item.id))
            }
            triggerSelection()
            enqueueSend(item, sendAtTap, () => rendered)
            return
          }
          inFlightIdsRef.current.add(item.id)
          if (mountedRef.current) {
            setSendingIds((prev) => addToIdSet(prev, item.id))
          }
          triggerSelection()
          enqueueSend(item, sendAtTap, () => renderPromptText(item))
          return
        }

        inFlightIdsRef.current.add(item.id)
        try {
          const rendered = await renderPromptText(item)
          if (!rendered.trim()) {
            return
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
            { text: 'Send', onPress: () => dispatchConfirmedSend(item, sendAtTap, rendered) }
          ])
        } finally {
          inFlightIdsRef.current.delete(item.id)
        }
        return
      }

      const rendered = await renderPromptText(item)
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

      triggerSelection()
      const nextValue = appendDraftText(valueRef.current, rendered)
      valueRef.current = nextValue
      onChangeTextRef.current(nextValue)
      fieldRef.current?.focus()
    },
    [
      canSend,
      clipboardWriter,
      data,
      dispatchConfirmedSend,
      enqueueSend,
      fieldRef,
      isBlockedByCooldown,
      onSend,
      renderPromptText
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
          const isSending = sendingIds.has(item.id)
          const isCoolingDown = !isSending && cooldownChipIds.has(item.id)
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
                isCoolingDown && styles.chipCooldown,
                pressed && !isSending && !isCoolingDown && pressedStyle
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
