import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function SelectionCopyButton({
  copied,
  onCopy
}: {
  copied?: boolean
  onCopy: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button variant="ghost" size="xs" onClick={onCopy}>
      {copied ? <Check className="text-status-success" /> : <Copy />}
      {copied
        ? t('components.native-chat.copyMessage.copied', 'Copied')
        : t('auto.components.nativeChat.contextMenu.copy', 'Copy')}
    </Button>
  )
}
