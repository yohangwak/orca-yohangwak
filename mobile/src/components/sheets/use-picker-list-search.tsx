import { useMemo, useRef, useState, type ComponentType, type ReactElement } from 'react'
import { Text, View, type FlatList } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileSearchField } from '../controls/MobileSearchField'
import { LIST_ROW_PADDING, SectionHeader } from '../list/ListGroup'
import {
  buildPickerListEntries,
  type PickerListEntry,
  type PickerListItem,
  type PickerListSection
} from './picker-list-entries'
import { PICKER_SEARCH_MIN_ITEMS, filterPickerItems } from './picker-list-search'

// Shows ~5 rows above the fold (Recent 3 + peek of Projects) while shrinking smoothly above the keyboard.
const COMPACT_SEARCH_LIST_HEIGHT = 336

/** PickerListDrawer's search field, section grouping and card-bounded rows. */
export function usePickerListSearch<T extends PickerListItem>({
  visible,
  items,
  searchPlaceholder,
  sections,
  ItemSeparator
}: {
  visible: boolean
  items: readonly T[]
  searchPlaceholder: string | undefined
  sections: readonly PickerListSection<T>[] | undefined
  ItemSeparator: ComponentType
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [query, setQuery] = useState('')
  const listRef = useRef<FlatList<PickerListEntry<T>>>(null)
  const wantsSearch = searchPlaceholder !== undefined && items.length >= PICKER_SEARCH_MIN_ITEMS
  // Upgrade to searchable if late-arriving items cross the threshold while open, but never drop an open search input.
  const [searchable, setSearchable] = useState(wantsSearch)
  const [wasVisible, setWasVisible] = useState(visible)
  if (visible !== wasVisible) {
    setWasVisible(visible)
    if (visible) {
      setSearchable(wantsSearch)
      setQuery('')
    }
  } else if (visible && !searchable && wantsSearch) {
    setSearchable(true)
  }

  const hasQuery = searchable && query.trim().length > 0
  const entries = useMemo(() => {
    if (hasQuery) {
      return buildPickerListEntries(filterPickerItems(items, query))
    }
    return buildPickerListEntries(items, searchable ? sections : undefined)
  }, [hasQuery, items, query, searchable, sections])

  return {
    listRef,
    searchable,
    entries,
    compactListStyle: styles.listCompactSearch,
    field:
      searchable && searchPlaceholder !== undefined ? (
        <View style={styles.search}>
          <MobileSearchField
            value={query}
            onChangeText={(next) => {
              setQuery(next)
              // The best matches come first; an old scroll offset would hide them.
              listRef.current?.scrollToOffset({ offset: 0, animated: false })
            }}
            placeholder={searchPlaceholder}
          />
        </View>
      ) : null,
    noMatches: hasQuery ? (
      <View style={styles.emptyCard}>
        <Text style={styles.noMatches} accessibilityLiveRegion="polite">
          {t('components.pickerListDrawer.noMatches', 'No matches')}
        </Text>
      </View>
    ) : undefined,
    renderEntry:
      (renderRow: (info: { item: T }) => ReactElement) =>
      ({ item: entry }: { item: PickerListEntry<T> }) => {
        if (entry.kind === 'header') {
          return (
            <SectionHeader
              title={entry.title}
              accessibilityLabel={entry.title}
              first={entry.first}
            />
          )
        }
        return (
          <View
            style={[
              styles.rowCard,
              entry.isFirst && styles.rowFirst,
              entry.isLast && styles.rowLast
            ]}
          >
            {!entry.isFirst ? <ItemSeparator /> : null}
            {renderRow({ item: entry.item })}
          </View>
        )
      }
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  search: {
    marginBottom: spacing.md,
    flexShrink: 0
  },
  listCompactSearch: {
    height: COMPACT_SEARCH_LIST_HEIGHT,
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0
  },
  rowCard: {
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  rowFirst: {
    borderTopLeftRadius: radii.surface,
    borderTopRightRadius: radii.surface
  },
  rowLast: {
    borderBottomLeftRadius: radii.surface,
    borderBottomRightRadius: radii.surface
  },
  emptyCard: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.lg,
    alignItems: 'center'
  },
  noMatches: {
    ...type.rowSubtitle,
    color: colors.textMuted
  }
}))
