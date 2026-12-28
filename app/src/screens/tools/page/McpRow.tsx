// The cards of the Connectors list for what's connected: a tool connected by address, one we build in, and Slack. How each
// stands is its page's own rule, and what can be done from the card is what its page offers this person. One that asks
// something of a person is a card under Needs you.
import { Spinner } from '@/components/ui/spinner'
import type { SlackTeammate, ToolDetail } from '../../../agent/types'
import { SLACK_NOT_SET_UP } from '../../../../shared/contract/error-codes'
import { SLACK_KEY } from '../../../shell/tool-route'
import type { ToolState } from '../../../state/derive'
import { LogoTile } from '../../../ui'
import { CardStatus, InUse, OnlyTag, PluginCard } from '../../plugin-card'
import { CHANNEL_LINE } from '../list'
import type { UpdateLine } from '../update-words'
import { useCardMenu } from '../use-card-menu'
import { ToolMark } from './ToolMark'
import { iconOf } from './icon-src'
import { isConnected, lostOf } from './view'
import type { Who } from './view'

/** A card's tile. */
export const CARD_TILE = 'rounded-plugin-tile border-0 text-base shadow-plugin-ring'
export const OnlyYou = () => <OnlyTag data-only-you>Only you</OnlyTag>
/** A line on what a tool is for, as a card has it: with no full stop, since it may be cut. */
export const cardLine = (line: string): string => line.replace(/\.$/, '')

export function McpRow({ detail, connection, who, onOpen, checking = false, found = null }: {
  detail: ToolDetail; connection: NonNullable<ToolDetail['connection']>; who: Who; onOpen: () => void
  /** Check for updates is reading its list now; what it found, until the results are closed. */
  checking?: boolean
  found?: UpdateLine | null
}) {
  // A person's pause comes first: until it's resumed, nothing else about it matters.
  const paused = detail.paused === true
  const down = !paused && lostOf(connection.state) === 'down'
  const admin = who === 'admin'
  const signsOut = connection.path !== 'none'
  const { menu, busy, question } = useCardMenu({
    toolKey: connection.id, name: detail.name,
    rights: {
      pause: admin && connection.state === 'live' && !paused, resume: admin && paused,
      disconnect: admin && isConnected(connection.state) && signsOut, remove: admin ? { id: connection.id, signsOut } : null,
    },
  })
  return (
    <>
      <PluginCard
        cardHooks={{ 'data-tool-row': true, 'data-mcp-row': connection.id }}
        tile={<ToolMark name={detail.name} logo={connection.logo} icon={iconOf(connection)} className={CARD_TILE} />}
        name={detail.name}
        /* The reader's own personal connection: no one else's runs use it, and no one else sees it here. */
        tag={connection.personal === true && <OnlyYou />}
        line={checking ? 'Checking its actions' : down ? "It isn't answering. Inhouse tries again when it needs it." : cardLine(detail.desc)}
        warn={down && !checking}
        onOpen={onOpen}
        actions={menu}
        status={busy ?? (checking ? <span className="flex w-8 justify-center text-muted-foreground"><Spinner label="Checking" className="size-4.5" /></span>
          : found !== null ? <CardStatus>{found.short}</CardStatus>
          : paused ? <CardStatus>Paused</CardStatus>
          : down ? null : <InUse />)}
      />
      {question}
    </>
  )
}

/** A tool we build in. `state`: as its page has it (`toolView`). */
export function BuiltInRow({ toolKey, detail, state, who, onOpen }: { toolKey: string; detail: ToolDetail; state: ToolState; who: Who; onOpen: () => void }) {
  const admin = who === 'admin'
  const paused = detail.paused === true || state === 'paused'
  const { menu, busy, question } = useCardMenu({
    toolKey, name: detail.name,
    rights: { pause: admin && state === 'connected' && !paused, resume: admin && paused, disconnect: admin && detail.canDisconnect === true, remove: null },
  })
  return (
    <>
      <PluginCard cardHooks={{ 'data-tool-row': true }} tile={<LogoTile k={toolKey} className={CARD_TILE} />} name={detail.name} line={cardLine(detail.desc)} onOpen={onOpen}
        actions={menu} status={busy ?? (paused ? <CardStatus>Paused</CardStatus> : <InUse />)} />
      {question}
    </>
  )
}

/** Slack's card: how Inhouse in Slack stands when it's set up, else that the team gets notices there. Its page has its controls. */
export function ChannelRow({ name, slack, onOpen }: { name: string; slack: SlackTeammate | null; onOpen: () => void }) {
  const set = slack !== null && slack.state !== SLACK_NOT_SET_UP ? slack : null
  const wrong = set === null ? null : set.state === 'off' ? 'Off' : set.working ? null : 'Not working'
  return (
    <PluginCard cardHooks={{ 'data-channel-row': true }} tile={<LogoTile k={SLACK_KEY} className={CARD_TILE} />} name={name} onOpen={onOpen}
      line={set === null ? CHANNEL_LINE : 'Tag @Inhouse in a channel or message it directly'}
      status={wrong === null ? <InUse /> : <CardStatus>{wrong}</CardStatus>} />
  )
}
