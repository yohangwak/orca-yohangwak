import { HOME_ROW_TEXT_INSET } from '../home/home-list-styles'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export const mobileAgentListRowsStylesSheet = themedStyleSheet((colors) => ({
  text: { flex: 1, minWidth: 0, paddingTop: 9, paddingBottom: 10, paddingRight: 14, gap: 3 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  statusLone: { alignSelf: 'center', marginTop: 0 },
  // Opaque so a swipe's actions stay hidden until the row slides off them.
  row: { backgroundColor: colors.sheetGroup },
  title: { ...type.rowTitle, flex: 1, minWidth: 0, fontWeight: '500', color: colors.textPrimary },
  titleUnread: { fontWeight: '600' },
  time: { ...type.meta, flexShrink: 0, color: colors.textMuted },
  preview: { ...type.rowSubtitle, color: colors.textSecondary },
  stateNeedsYou: { color: colors.agentQuestionText, fontWeight: '600' },
  stateFailed: { color: colors.statusRed, fontWeight: '600' },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  place: { ...type.meta, flexShrink: 1, minWidth: 0, color: colors.textMuted },
  placeLine: { flexDirection: 'row', flexShrink: 1, minWidth: 0 },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 8,
    marginLeft: 'auto'
  },
  workers: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  workersLabel: { ...type.meta, fontWeight: '500', color: colors.textSecondary },
  foldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingLeft: HOME_ROW_TEXT_INSET,
    paddingRight: spacing.lg
  },
  foldLabel: { fontSize: 14, color: colors.textSecondary }
}))
