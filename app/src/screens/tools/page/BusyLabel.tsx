// A button's words while its request is out: a spinner and what is happening, so a press that takes a moment shows it took.
import { Spinner } from '@/components/ui/spinner'

export function BusyLabel({ busy, idle, doing }: { busy: boolean; idle: string; doing: string }) {
  return busy ? <><Spinner aria-hidden="true" />{doing}</> : idle
}
