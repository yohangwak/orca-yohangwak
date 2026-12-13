import { useCallback, type RefObject } from 'react'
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

  const runPrompt = useCallback(
    async (item: MobileQuickPromptItem, forceInsert: boolean) => {
      if (!data) {
        return
      }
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
      const execute = async (): Promise<void> => {
        triggerSelection()
        if (!forceInsert && item.mode === 'copy') {
          try {
            await clipboardWriter.writeText(rendered)
            data.onToast(`Copied: ${item.label}`, 1600)
          } catch {
            data.onToast('Could not copy prompt', 2000)
          }
          return
        }
        if (!forceInsert && item.mode === 'send' && !data.composeOnlyMode && canSend) {
          const accepted = await onSend(rendered)
          if (accepted) {
            return
          }
        }
        onChangeText(appendDraftText(value, rendered))
        fieldRef.current?.focus()
      }
      if (item.confirm && !forceInsert && item.mode === 'send' && !data.composeOnlyMode) {
        const preview = rendered.length > 140 ? `${rendered.slice(0, 140)}…` : rendered
        Alert.alert(item.label, preview, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Send', onPress: () => void execute() }
        ])
        return
      }
      await execute()
    },
    [canSend, clipboardReader, clipboardWriter, data, fieldRef, onChangeText, onSend, value]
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
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              onPress={() => void runPrompt(item, false)}
              onLongPress={() => void runPrompt(item, true)}
              style={({ pressed }) => [
                styles.chip,
                accent ? { borderColor: accent } : null,
                pressed && pressedStyle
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
