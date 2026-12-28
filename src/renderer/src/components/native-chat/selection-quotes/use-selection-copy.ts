import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'

const COPIED_FEEDBACK_MS = 1500

export function useSelectionCopy<Offer extends { text: string; copied?: boolean; anchor: unknown }>(
  rootRef: RefObject<HTMLElement | null>,
  request: Offer | null,
  setRequest: Dispatch<SetStateAction<Offer | null>>
): (offer: Offer, readCopyText: (root: HTMLElement) => string) => Promise<void> {
  const copiedTimerRef = useRef<number>(undefined)
  const copyAttemptRef = useRef(0)
  // Why: a Copy write resolves after later renders; it must see the offer showing now.
  const currentRequestRef = useRef<Offer | null>(null)
  useEffect(() => {
    currentRequestRef.current = request
  }, [request])

  useEffect(() => () => window.clearTimeout(copiedTimerRef.current), [])

  return async (offer, readCopyText) => {
    const root = rootRef.current
    const text = (root && readCopyText(root)) || offer.text
    // Why: the write is async; a newer offer (another anchor) must not be touched.
    const stillOffered = (current: Offer | null): current is Offer =>
      current?.anchor === offer.anchor
    // Why: writes can overlap; only the latest Copy may report back or close the offer.
    const attempt = ++copyAttemptRef.current
    window.clearTimeout(copiedTimerRef.current)
    let failed = false
    try {
      await window.api.ui.writeClipboardText(text)
    } catch {
      failed = true
    }
    // A newer offer or Copy owns the popover and its close timer now.
    if (attempt !== copyAttemptRef.current || !stillOffered(currentRequestRef.current)) {
      return
    }
    if (failed) {
      setRequest((current) => (stillOffered(current) ? null : current))
      return
    }
    setRequest((current) => (stillOffered(current) ? { ...current, copied: true } : current))
    copiedTimerRef.current = window.setTimeout(
      () => setRequest((current) => (stillOffered(current) ? null : current)),
      COPIED_FEEDBACK_MS
    )
  }
}
