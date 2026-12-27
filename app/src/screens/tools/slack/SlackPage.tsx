// Tools > Slack: a person links their own Slack account, an Admin turns Inhouse in Slack on and picks its channels (a Member
// reads both), and how it works. Under them, what the separate Slack connection does here, when there is one.
import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { SLACK_NOT_SET_UP } from '../../../../shared/contract/error-codes'
import { SUPPORT_EMAIL } from '../../../../shared/support-contact'
import type { SlackTeammate, ToolChannel } from '../../../agent/types'
import { fmtDay } from '../../../lib/format'
import { display } from '../../../state/display'
import { useUi } from '../../../state/store'
import { Button, DetailList, EmptyState, Icon, LogoTile, Page, PageHeader, SectionHeader, Switch } from '../../../ui'
import { TAP } from '../../../ui/fields'
import { LoadError } from '../../../ui/retry'
import { Select } from '../../../ui/select-field'
import { BusyLabel } from '../page/BusyLabel'
import { CHANNELS_MAX } from './store'
import type { SlackState } from './store'
import { slackStore, useSlack } from './use-slack'

const LABEL = 'mt-7 mb-2.5'
const CARD = 'rounded-2xl border border-border bg-card px-5'

/** The page's status, beside its title. */
const statusOf = (s: SlackTeammate): string => s.state === SLACK_NOT_SET_UP ? 'Not set up' : s.state === 'off' ? 'Off' : s.working ? 'On' : 'Not working'

function Row({ title, children, control }: { title: string; children: ReactNode; control?: ReactNode }) {
  return (
    <div data-slack-row className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-divider py-4 first:border-t-0">
      <div className="min-w-0 grow basis-55">
        <div className="text-md font-strong wrap-anywhere">{title}</div>
        <div className="text-sm text-pretty text-muted-foreground">{children}</div>
      </div>
      {control}
    </div>
  )
}

/** `channel`: where the connection's notices go. `connection`: the brand's own Slack connection, which has its own page. */
export function SlackPage({ channel, connection, manage }: { channel?: ToolChannel; connection?: { key: string; name: string }; manage: boolean }) {
  const go = useUi(s => s.go)
  const state = useSlack()
  const { slack, failed } = state
  return (
    <Page className="pt-4.5">
      <Button variant="quiet" onClick={() => go('apps')} className="gap-1">
        <Icon name="arrow_back" size={17} />Tools
      </Button>
      <PageHeader className="mt-4" title="Slack" description="Tag @Inhouse in a channel or message it directly, and it works in the thread."
        leading={<LogoTile k="slack" size="xl" className="shadow-card" />}
        tag={slack !== null && <Badge variant="status" size="md">{statusOf(slack)}</Badge>} />
      {slack === null && (failed ? <LoadError what="Slack" onRetry={() => void slackStore.read()} /> : <EmptyState className="mt-6" variant="inline">Loading Slack.</EmptyState>)}
      {slack !== null && <>
        {(slack.state !== SLACK_NOT_SET_UP || slack.me.linked) && <Account slack={slack} busy={state.busy} manage={manage} />}
        <Teammate slack={slack} state={state} manage={manage} />
      </>}
      {/* What's below waits for the settings above it, so it's never drawn first and then pushed down. */}
      {(slack !== null || failed) && <>
        <SectionHeader title="How it works" className={LABEL} />
        <div className={CARD}>
          <Row title="In channels">Inhouse uses only the team's tools and team memory, never anyone's personal tools, tasks or memory.</Row>
          <Row title="Changes still ask first">Approve in the thread. Refunds, spending and messages to customers open in Inhouse.</Row>
          <Row title="Guests and other companies">Inhouse only answers full members of your workspace who linked their account.</Row>
        </div>
        <Notices channel={channel} connection={connection} />
      </>}
    </Page>
  )
}

function Account({ slack, busy, manage }: { slack: SlackTeammate; busy: SlackState['busy']; manage: boolean }) {
  const tap = useUi(s => s.phone) ? TAP : undefined
  const { me } = slack
  return (
    <>
      <SectionHeader title="Your Slack account" className={LABEL} />
      <div className={CARD}>
        {me.linked ? (
          <Row title={`Linked as ${me.name}`} control={(
            <Button key="link" variant="outline" size="lg" className={tap} disabled={busy !== null} onClick={() => void slackStore.unlink()}><BusyLabel busy={busy === 'unlink'} idle="Unlink" doing="Unlinking" /></Button>
          )}>What you ask in Slack runs as you, with your permissions.</Row>
        ) : slack.state === 'on' ? (
          <Row title="Link your Slack account" control={(
            <Button key="link" size="lg" className={tap} disabled={busy !== null} onClick={() => void slackStore.link()}><BusyLabel busy={busy === 'link'} idle="Link Slack" doing="Opening Slack" /></Button>
          )}>Sign in to Slack once, so Inhouse knows it's you. It keeps your Slack name and ID, nothing else.</Row>
        ) : (
          <Row title="Not linked">{manage ? 'Turn on Inhouse in Slack first, then link your account.' : 'You can link your account once an admin turns on Inhouse in Slack.'}</Row>
        )}
      </div>
    </>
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
    <>
      <SectionHeader title="Inhouse in Slack" className={LABEL} />
      <div className={CARD}>
        {slack.state === SLACK_NOT_SET_UP ? (
          <Row title="Not set up yet">Our team sets it up with you. Email {SUPPORT_EMAIL} to get started.</Row>
        ) : (
          <Row title={on ? 'Turned on' : 'Turned off'} control={manage && <Switch on={on} label="Inhouse in Slack" disabled={busy} onChange={() => void slackStore.turn(!on)} />}>
            {on ? 'Everyone on the team can ask in Slack once they link their account.'
              : slack.channels.length > 0 ? "Inhouse doesn't answer in Slack while this is off. Its channels are kept." : "Inhouse doesn't answer in Slack while this is off."}
          </Row>
        )}
        {on && !slack.working && (
          <Row title="Slack isn't answering" control={<Button variant="outline" size="lg" className={tap} disabled={busy} onClick={() => void slackStore.read()}>Try again</Button>}>
            <span className="text-warning-text">Slack refused the Inhouse app or can't be reached, so Inhouse can't answer there now. If it lasts, email {SUPPORT_EMAIL}.</span>
          </Row>
        )}
        {on && slack.channels.map(c => (
          <Row key={c.id} title={`#${c.name}`} control={edit && (
            <Button variant="outline" size="lg" className={tap} aria-label={`Remove #${c.name}`} disabled={busy} onClick={() => void slackStore.remove(c.id)}>Remove</Button>
          )}>Anyone in the channel can see what Inhouse answers here.</Row>
        ))}
        {on && slack.channels.length === 0 && !edit && <Row title="No channels yet">Inhouse answers direct messages only.</Row>}
        {edit && <AddChannel slack={slack} picker={state.picker} busy={busy} tap={tap} />}
      </div>
    </>
  )
}

function AddChannel({ slack, picker, busy, tap }: { slack: SlackTeammate; picker: SlackState['picker']; busy: boolean; tap?: string }) {
  if (slack.channels.length >= CHANNELS_MAX) return <Row title="Add a channel">{`Inhouse works in up to ${CHANNELS_MAX} channels. Remove one to add another.`}</Row>
  if (picker.status === 'error') {
    return <Row title="Add a channel" control={<Button variant="outline" size="lg" className={tap} onClick={() => void slackStore.loadChannels()}>Try again</Button>}>We couldn't read your channels from Slack.</Row>
  }
  const left = picker.channels.filter(c => !slack.channels.some(x => x.id === c.id))
  const blocked = Object.fromEntries(left.filter(c => c.shared).map(c => [`#${c.name}`, 'Shared with another company']))
  const loading = picker.status === 'loading' && picker.channels.length === 0
  return (
    <Row title="Add a channel" control={(
      <Select label="Add a channel" value="" options={left.map(c => `#${c.name}`)} blocked={blocked} disabled={busy || loading || left.length === 0}
        display={loading ? 'Loading channels' : left.length === 0 ? 'No channels left' : 'Choose a channel'}
        onChange={v => { const c = left.find(x => !x.shared && `#${x.name}` === v); if (c) void slackStore.add(c) }} />
    )}>
      Public channels only. Channels shared with another company can't be added.{picker.truncated && ' Showing the first 2,000 channels.'}
    </Row>
  )
}

/** The separate Slack connection: where its notices go, and the way to its own page. */
function Notices({ channel, connection }: { channel?: ToolChannel; connection?: { key: string; name: string } }) {
  const openTool = useUi(s => s.openTool)
  const items: [string, ReactNode][] = []
  if (connection) items.push(['Connection', <Button key="connection" variant="link" className="h-auto p-0 text-base underline underline-offset-3" onClick={() => openTool(connection.key)}>{connection.name}</Button>])
  if (channel) {
    items.push(['Connected', fmtDay(channel.since, display())])
    if (channel.channel) items.push(['Channel', channel.channel])
    if (channel.sends?.length) items.push(['What it sends', <ul key="sends">{channel.sends.map(x => <li key={x}>{x}</li>)}</ul>])
    items.push(['Website', <a key="site" href={`https://${channel.site}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-3">{channel.site} ↗</a>])
  }
  if (items.length === 0) return null
  return (
    <>
      <SectionHeader title="Notices from your agent" className={LABEL} />
      <DetailList variant="relaxed" items={items} className={cn(CARD, 'py-2.5 text-base')} />
    </>
  )
}
