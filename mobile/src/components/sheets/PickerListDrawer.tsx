import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { FlatList, StyleSheet, Text, View } from 'react-native'

import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { BOTTOM_DRAWER_HIDE_DURATION_MS } from '../bottom-drawer/bottom-drawer-constants'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListRow } from '../list/ListGroup'
import { SheetHeader } from '../nav-bar/SheetHeader'
import type { PickerListSection } from './picker-list-entries'
import { usePickerListSearch } from './use-picker-list-search'

type PickerListItem = { id: string; label: string; detail?: string }

type Props<T extends PickerListItem> = {
  visible: boolean
  title: string
  items: T[]
  selectedId: string
  onSelect: (item: T) => void
  onClose: () => void
  renderIcon?: (item: T) => ReactNode
  /** Shows a search field and compact scrollable viewport once the list reaches PICKER_SEARCH_MIN_ITEMS. */
  searchPlaceholder?: string
  /** Optional grouped view when the search query is empty; falls back to flat ranked results while searching. */
  sections?: readonly PickerListSection<T>[]
  /** Richer content under a row's label, such as an account's usage. */
  renderDetail?: (item: T) => ReactNode
  /** A muted line under the list that says what a pick changes. */
  footnote?: string
  /** What a screen reader says for a row when its label alone can't tell it from another. */
  accessibilityLabelFor?: (item: T) => string
}

export function PickerListDrawer<T extends PickerListItem>({
  visible,
  title,
  items,
  selectedId,
  onSelect,
  onClose,
  renderIcon,
  searchPlaceholder,
  sections,
  renderDetail,
  footnote,
  accessibilityLabelFor
}: Props<T>) {
  const styles = useThemedStyles(stylesSheet)
  const colorScheme = useMobileColorScheme()
  const [closing, setClosing] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drawerVisible = visible && !closing
  const search = usePickerListSearch({
    visible,
    items,
    searchPlaceholder,
    sections,
    ItemSeparator: renderIcon ? PickerIconSeparator : PickerSeparator
  })

  useEffect(() => {
    if (visible) {
      setClosing(false)
    }
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
    }
  }, [visible])

  const finishClose = useCallback(() => {
    setClosing(false)
    onClose()
  }, [onClose])

  const closeThenSelect = useCallback(
    (item: T) => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
      }
      setClosing(true)
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null
        onClose()
        onSelect(item)
      }, BOTTOM_DRAWER_HIDE_DURATION_MS)
    },
    [onClose, onSelect]
  )

  return (
    <BottomDrawer
      visible={drawerVisible}
      onClose={finishClose}
      dragContentToDismiss={false}
      contentScrollable={false}
    >
      <View style={styles.header}>
        <SheetHeader title={title} />
      </View>
      {search.field}
      <FlatList
        ref={search.listRef}
        data={search.entries}
        extraData={colorScheme}
        keyExtractor={(entry) => entry.key}
        style={search.searchable ? search.compactListStyle : styles.group}
        contentContainerStyle={search.entries.length === 0 ? styles.emptyContent : undefined}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={search.searchable ? 'on-drag' : undefined}
        nestedScrollEnabled
        ListEmptyComponent={search.noMatches}
        renderItem={search.renderEntry(({ item }) => (
          <ListRow
            title={item.label}
            subtitle={item.detail || undefined}
            detail={renderDetail?.(item)}
            accessibilityLabel={accessibilityLabelFor?.(item)}
            leading={renderIcon ? (renderIcon(item) ?? null) : undefined}
            selected={item.id === selectedId}
            onPress={() => closeThenSelect(item)}
          />
        ))}
      />
      {footnote ? <Text style={styles.footnote}>{footnote}</Text> : null}
    </BottomDrawer>
  )
}

function PickerSeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

function PickerIconSeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={[styles.separator, styles.separatorIcon]} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    marginTop: -spacing.xs,
    flexShrink: 0
  },
  group: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    overflow: 'hidden',
    maxHeight: 460,
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0
  },
  footnote: {
    ...type.footnote,
    color: colors.textMuted,
    textAlign: 'center',
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg
  },
  emptyContent: {
    minHeight: spacing.xl
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: LIST_ROW_PADDING
  },
  separatorIcon: {
    marginLeft: LIST_LEADING_INSET
  }
}))
