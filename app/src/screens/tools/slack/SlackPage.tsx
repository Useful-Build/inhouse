// Slack's own page: a person links their own Slack account, an Admin turns Inhouse in Slack on and picks its channels (a Member
// reads both), and how it works. Beside them, how it stands and what the separate Slack connection sends, when there is one.
import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { SLACK_NOT_SET_UP } from '../../../../shared/contract/error-codes'
import { SUPPORT_EMAIL } from '../../../../shared/support-contact'
import type { SlackTeammate, ToolChannel } from '../../../agent/types'
import { fmtDay } from '../../../lib/format'
import { display } from '../../../state/display'
import { useUi } from '../../../state/store'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { Button, EmptyState, Icon, LogoTile, MenuItem, PluginPage, PageHeader, Switch } from '../../../ui'
import { DetailColumns, DetailFacts, DetailSection, PANEL } from '../../../ui/detail'
import type { DetailFact } from '../../../ui/detail'
import { TAP } from '../../../ui/fields'
import { LoadError } from '../../../ui/retry'
import { BusyLabel } from '../page/BusyLabel'
import { Back, FactLink } from '../page/ConnectorPage'
import { CHANNELS_MAX } from './store'
import type { SlackState } from './store'
import { slackStore, useSlack } from './use-slack'

/** The page's status, in the rail. */
const statusOf = (s: SlackTeammate): string => s.state === SLACK_NOT_SET_UP ? 'Not set up' : s.state === 'off' ? 'Off' : s.working ? 'On' : 'Not working'

/** One row of a card: a title, a line under it and its control. */
function Row({ title, sub = false, children, control }: { title?: string; /** A row under the card's first one, a little closer. */ sub?: boolean; children: ReactNode; control?: ReactNode }) {
  return (
    <div data-slack-row className={cn('flex flex-wrap items-center gap-x-7 gap-y-3 border-t border-border px-5 first:border-t-0', sub ? 'py-3.5' : 'py-4')}>
      <div className="min-w-0 grow basis-55">
        {title !== undefined && <div className="text-base font-medium wrap-anywhere">{title}</div>}
        <div className={cn('text-sm text-pretty text-muted-foreground', title !== undefined && 'mt-px')}>{children}</div>
      </div>
      {control}
    </div>
  )
}

function How({ icon, title, children }: { icon: string; title: string; children: ReactNode }) {
  return (
    <li data-slack-row className="flex gap-3.5 border-t border-border py-3.5 first:border-t-0">
      <Icon name={icon} size={20} className="mt-px flex-none text-foreground-3" />
      <div className="min-w-0 flex-1">
        <div className="text-base font-medium">{title}</div>
        <div className="mt-px text-sm text-pretty text-muted-foreground">{children}</div>
      </div>
    </li>
  )
}

/** `channel`: where the connection's notices go. `connection`: the brand's own Slack connection, which has its own page. */
export function SlackPage({ channel, connection, manage }: { channel?: ToolChannel; connection?: { key: string; name: string }; manage: boolean }) {
  const state = useSlack()
  const { slack, failed } = state
  return (
    <PluginPage>
      <Back />
      <PageHeader size="plugin" className="mt-8" title="Slack" description="Tag @Inhouse in a channel or message it directly"
        leading={<LogoTile k="slack" size="xl" className="rounded-plugin-card border-0 shadow-plugin-ring" />} />
      {/* The rest waits for the settings, so it's never drawn first and then pushed down. */}
      {slack === null && !failed ? <EmptyState className="mt-7.5" variant="inline">Loading Slack.</EmptyState> : (
        <DetailColumns className="mt-7.5 animate-plugin-rise" railLabel="About Slack" rail={<Rail slack={slack} channel={channel} connection={connection} />}>
          {slack === null ? <LoadError what="Slack" onRetry={() => void slackStore.read()} /> : <>
            {(slack.state !== SLACK_NOT_SET_UP || slack.me.linked) && <Account slack={slack} busy={state.busy} manage={manage} />}
            <Teammate slack={slack} state={state} manage={manage} />
          </>}
          <DetailSection title="How it works">
            <ul className={cn(PANEL, 'm-0 list-none px-5 py-1')}>
              <How icon="group" title="In channels">Inhouse uses only the team's connectors and team memory there, never anyone's personal ones.</How>
              <How icon="front_hand" title="Changes still ask first">Approve in the thread. Refunds, spending and messages to customers open in Inhouse.</How>
              <How icon="lock" title="Guests and other companies">Inhouse only answers full members of your workspace who linked their account.</How>
            </ul>
          </DetailSection>
        </DetailColumns>
      )}
    </PluginPage>
  )
}

function Account({ slack, busy, manage }: { slack: SlackTeammate; busy: SlackState['busy']; manage: boolean }) {
  const tap = useUi(s => s.phone) ? TAP : undefined
  const { me } = slack
  return (
    <DetailSection title="Your Slack account">
      <div className={PANEL}>
        {me.linked ? (
          <Row title={`Linked as ${me.name}`} control={(
            <Button key="link" variant="outline" className={tap} disabled={busy !== null} onClick={() => void slackStore.unlink()}><BusyLabel busy={busy === 'unlink'} idle="Unlink" doing="Unlinking" /></Button>
          )}>What you ask in Slack runs as you, with your permissions.</Row>
        ) : slack.state === 'on' ? (
          <Row title="Not linked yet" control={(
            <Button key="link" className={tap} disabled={busy !== null} onClick={() => void slackStore.link()}><BusyLabel busy={busy === 'link'} idle="Link Slack" doing="Opening Slack" /></Button>
          )}>Sign in to Slack once, so Inhouse knows it's you. It keeps your Slack name and ID, nothing else.</Row>
        ) : (
          <Row title="Not linked yet">{manage ? 'Turn on Inhouse in Slack first, then link your account.' : 'You can link your account once an admin turns on Inhouse in Slack.'}</Row>
        )}
      </div>
    </DetailSection>
  )
}

function Teammate({ slack, state, manage }: { slack: SlackTeammate; state: SlackState; manage: boolean }) {
  const tap = useUi(s => s.phone) ? TAP : undefined
  const on = slack.state === 'on'
  const busy = state.busy !== null
  // Slack answers for a channel as it's added, so channels change only while Slack lets the app in.
  const edit = manage && on && slack.working
  useEffect(() => { if (edit) void slackStore.loadChannels() }, [edit])
  return (
    <DetailSection title="Inhouse in Slack">
      <div className={PANEL}>
        {slack.state === SLACK_NOT_SET_UP ? (
          <Row title="Not set up yet">Our team sets it up with you. Email {SUPPORT_EMAIL} to get started.</Row>
        ) : (
          <Row title="Answer in Slack" control={manage ? <Switch on={on} label="Inhouse in Slack" disabled={busy} onChange={() => void slackStore.turn(!on)} /> : <span className="flex-none text-base text-muted-foreground">{on ? 'On' : 'Off'}</span>}>
            {on ? 'Everyone on the team can ask in Slack once they link their account.'
              : slack.channels.length > 0 ? "Inhouse doesn't answer in Slack while this is off. Its channels are kept." : "Inhouse doesn't answer in Slack while this is off."}
          </Row>
        )}
        {on && !slack.working && (
          <Row sub title="Slack isn't answering" control={<Button variant="outline" className={tap} disabled={busy} onClick={() => void slackStore.read()}>Try again</Button>}>
            <span className="text-warning-text">Slack refused the Inhouse app or can't be reached, so Inhouse can't answer there now. If it lasts, email {SUPPORT_EMAIL}.</span>
          </Row>
        )}
        {on && slack.channels.map(c => (
          <Row key={c.id} sub title={`#${c.name}`} control={edit && (
            <Button variant="ghost" className={cn('-mr-2 text-foreground-3', tap)} aria-label={`Remove #${c.name}`} disabled={busy} onClick={() => void slackStore.remove(c.id)}>Remove</Button>
          )}>Anyone in the channel can see what Inhouse answers here.</Row>
        ))}
        {on && slack.channels.length === 0 && <Row sub title="No channels yet">Inhouse answers direct messages only.</Row>}
        {edit && <AddChannel slack={slack} picker={state.picker} busy={busy} tap={tap} />}
      </div>
    </DetailSection>
  )
}

function AddChannel({ slack, picker, busy, tap }: { slack: SlackTeammate; picker: SlackState['picker']; busy: boolean; tap?: string }) {
  if (slack.channels.length >= CHANNELS_MAX) return <Row sub>{`Inhouse works in up to ${CHANNELS_MAX} channels. Remove one to add another.`}</Row>
  if (picker.status === 'error') {
    return <Row sub control={<Button variant="outline" className={tap} onClick={() => void slackStore.loadChannels()}>Try again</Button>}>We couldn't read your channels from Slack.</Row>
  }
  const left = picker.channels.filter(c => !slack.channels.some(x => x.id === c.id))
  const loading = picker.status === 'loading' && picker.channels.length === 0
  const label = loading ? 'Loading channels' : left.length === 0 ? 'No channels left' : 'Add a channel'
  return (
    <Row sub control={(
      // Typing a channel's first letters jumps to it, so a long list needs no search of its own.
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className={tap} disabled={busy || loading || left.length === 0}>{!loading && left.length > 0 && <Icon name="add" size={18} />}{label}</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={16} className="max-h-list-cap min-w-52 rounded-xl p-1.25">
          {left.map(c => (
            <MenuItem key={c.id} disabled={c.shared} aria-disabled={c.shared || undefined} textValue={c.name} className="h-auto min-h-8.5 rounded-md py-1 text-base" onSelect={() => void slackStore.add(c)}>
              <span>#{c.name}{c.shared && <span className="block text-xs">Shared with another company</span>}</span>
            </MenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )}>
      Public channels only. Channels shared with another company can't be added.{picker.truncated && ' Showing the first 2,000 channels.'}
    </Row>
  )
}

/** How it stands, then the separate Slack connection: the way to its own page, and where its notices go. */
function Rail({ slack, channel, connection }: { slack: SlackTeammate | null; channel?: ToolChannel; connection?: { key: string; name: string } }) {
  const openTool = useUi(s => s.openTool)
  const facts: DetailFact[] = []
  if (slack !== null) facts.push({ label: 'Status', value: <span data-tool-status>{statusOf(slack)}</span> })
  if (channel) facts.push({ label: 'Since', value: fmtDay(channel.since, display()) })
  if (connection) facts.push({ label: 'Connection', value: <FactLink onClick={() => openTool(connection.key)}>{connection.name}</FactLink> })
  if (channel) facts.push({ label: 'Website', value: <a href={`https://${channel.site}`} target="_blank" rel="noopener noreferrer" className="hover:underline hover:underline-offset-3">{channel.site}</a> })
  return (
    <>
      {facts.length > 0 && <DetailSection title="Connection" gap="facts"><DetailFacts facts={facts} /></DetailSection>}
      {channel?.sends !== undefined && channel.sends.length > 0 && (
        <DetailSection title={channel.channel ? `Sent to ${channel.channel}` : 'What it sends'} gap="none">
          <ul className="m-0 list-none p-0 text-sm leading-normal text-pretty text-muted-foreground">{channel.sends.map(x => <li key={x} className="mt-1">{x}</li>)}</ul>
        </DetailSection>
      )}
    </>
  )
}
