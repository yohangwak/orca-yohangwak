import { useRef, type RefObject } from 'react'

/** Where focus lands after the pane menu closes on a strip too narrow to show its trigger. */
export function usePaneCloseButtonFocus(triggerRef: RefObject<HTMLButtonElement | null>) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const dismissedOutsideRef = useRef(false)
  return {
    closeButtonRef,
    onOpenChange: (next: boolean): void => {
      if (next) {
        dismissedOutsideRef.current = false
      }
    },
    onInteractOutside: (): void => {
      dismissedOutsideRef.current = true
    },
    onCloseAutoFocus: (event: Event, isFocused: boolean): void => {
      const dismissedOutside = dismissedOutsideRef.current
      dismissedOutsideRef.current = false
      if (!isFocused) {
        return
      }
      const triggerHidden =
        triggerRef.current?.checkVisibility?.() === false ||
        triggerRef.current?.offsetParent === null
      if (triggerHidden) {
        event.preventDefault()
        const close = closeButtonRef.current
        if (!dismissedOutside && close?.offsetParent) {
          close.focus()
        }
      }
    }
  }
}
