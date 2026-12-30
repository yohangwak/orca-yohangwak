import { createRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileQuickPromptItem } from './mobile-quick-prompts-model'

const mockToast = vi.hoisted(() => vi.fn())
const mockPrompts = vi.hoisted(() => ({ current: [] as MobileQuickPromptItem[] }))

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    hairlineWidth: 1,
    flatten: (s: unknown) => s
  },
  Text: 'Text',
  View: 'View'
}))

vi.mock('../../../platform/clipboard/clipboard', () => ({
  useClipboardReader: () => ({ readText: vi.fn(async () => '') }),
  useClipboardWriter: () => ({ writeText: vi.fn(async () => {}) })
}))

vi.mock('../../../platform/haptics/haptics', () => ({
  triggerSelection: vi.fn()
}))

vi.mock('../../../theme/use-mobile-color-scheme', () => ({
  useMobileColorScheme: () => 'dark',
  useMobileColors: () => ({
    accentBlue: '#3b82f6',
    statusGreen: '#22c55e',
    statusAmber: '#f59e0b',
    statusRed: '#ef4444',
    composerSurface: '#18181b',
    composerBorder: '#27272a',
    textPrimary: '#fafafa'
  })
}))

vi.mock('./mobile-quick-prompts-context', () => ({
  useMobileQuickPrompts: () => ({
    prompts: mockPrompts.current,
    composeOnlyMode: false,
    workspaceName: 'ws',
    branch: 'main',
    onToast: mockToast
  })
}))

import { MobileNativeChatQuickPromptsBar } from './MobileNativeChatQuickPromptsBar'

function makePrompt(id: string, label: string, text: string): MobileQuickPromptItem {
  return {
    id,
    label,
    text,
    scope: 'global',
    projectName: null,
    mode: 'send',
    pinned: true,
    pinSlot: null,
    confirm: false,
    icon: '',
    tone: 'default',
    useCount: 0,
    lastUsedAt: 0
  }
}

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  mockToast.mockReset()
  vi.useRealTimers()
})

describe('MobileNativeChatQuickPromptsBar', () => {
  it('blocks rapid duplicate taps per card while letting different cards send back-to-back in order', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'))

    mockPrompts.current = [
      makePrompt('card-a', 'Proceed', 'Go ahead'),
      makePrompt('card-b', 'Review', 'Review changes'),
      makePrompt('card-c', 'Compact', '/compact')
    ]

    const sent: string[] = []
    let activeSends = 0
    let maxConcurrent = 0
    const resolvers: Array<() => void> = []

    const onSend = vi.fn(
      (text: string) =>
        new Promise<boolean>((resolve) => {
          activeSends += 1
          maxConcurrent = Math.max(maxConcurrent, activeSends)
          sent.push(text)
          resolvers.push(() => {
            activeSends -= 1
            resolve(true)
          })
        })
    )

    act(() => {
      renderer = create(
        <MobileNativeChatQuickPromptsBar
          value=""
          onChangeText={vi.fn()}
          onSend={onSend}
          fieldRef={createRef()}
          canSend
        />
      )
    })

    const pressChip = (label: string) => {
      const chip = renderer!.root.find((node) => node.props.accessibilityLabel === label)
      chip.props.onPress()
    }

    // Tap A, duplicate-tap A while in-flight, and immediately tap B (different card) with 0ms gap.
    await act(async () => {
      pressChip('Proceed')
      pressChip('Proceed')
      pressChip('Review')
      await Promise.resolve()
    })

    expect(sent).toEqual(['Go ahead'])
    expect(maxConcurrent).toBe(1)

    // Completing A must immediately drain queued B without waiting for any cross-card cooldown.
    await act(async () => {
      resolvers.shift()!()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(sent).toEqual(['Go ahead', 'Review changes'])
    expect(maxConcurrent).toBe(1)

    // Complete B, then immediately tap C (different card) and A (still in A's own 1.5s cooldown).
    await act(async () => {
      resolvers.shift()!()
      await Promise.resolve()
      await Promise.resolve()
      pressChip('Compact')
      pressChip('Proceed')
      await Promise.resolve()
    })

    expect(sent).toEqual(['Go ahead', 'Review changes', '/compact'])
    expect(mockToast).toHaveBeenCalledTimes(1)
    expect(mockToast).toHaveBeenCalledWith('Already sent: Proceed', 1200)

    await act(async () => {
      resolvers.shift()!()
      await Promise.resolve()
    })

    // After 1.5s cooldown expires, A can be sent again.
    await act(async () => {
      vi.advanceTimersByTime(1500)
      pressChip('Proceed')
      await Promise.resolve()
    })

    expect(sent).toEqual(['Go ahead', 'Review changes', '/compact', 'Go ahead'])
    await act(async () => {
      resolvers.shift()!()
      await Promise.resolve()
    })
  })
})
