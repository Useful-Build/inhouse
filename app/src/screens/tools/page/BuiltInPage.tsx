// The page of a tool we build in (Shopify, and the demo's sample tools), as a source for the page every connector has
// (ConnectorPage.tsx). Everything follows the tool's state in the agent's data (toolView); Shopify's actions and their
// levels are its own read (ShopifyPermissions.tsx), so only it has a Permissions tab.
import { useState } from 'react'
import { agent } from '../../../agent'
import { LOGIN_BY_US } from '../../../../shared/support-contact'
import { askAdmins } from '../../../lib/admins'
import { fmtDay } from '../../../lib/format'
import { useResetOnRestore } from '../../../lib/use-reset-on-restore'
import { toolDetail, toolView } from '../../../state/derive'
import { display } from '../../../state/display'
import { useCtx, useUi } from '../../../state/store'
import { useToolTab } from './tool-tab'
import { Button, Icon, LogoTile } from '../../../ui'
import type { DetailFact } from '../../../ui/detail'
import { LoadError } from '../../../ui/retry'
import { connectTool } from '../reconnect'
import { ConnectorPage } from './ConnectorPage'
import type { PageNotice } from './ConnectorPage'
import { useCustomerDetailsLevel } from './CustomerDetailsLevel'
import { canLines, readOnlyLine } from './levels'
import type { CanLine } from './levels'
import { ASK_FIRST_MEANS, levelOf, ShopifyPermissions, useShopifyActions } from './ShopifyPermissions'
import type { UsedBy } from './skills-using'
import { useControls } from './use-controls'
import { pausedNotice, signInEnded } from './view'
import type { Notice } from './view'

/** How Shopify is connected: ours to set up, so there's no sign-in to renew here. */
const SHOPIFY_NOTE = 'Connected through a custom app on your store, set up by Inhouse support.'

export function BuiltInPage({ toolKey, manage, admins, skills }: { toolKey: string; manage: boolean; admins: readonly string[]; skills: UsedBy }) {
  const ctx = useCtx()
  const ask = useUi(s => s.ask)
  const newChat = useUi(s => s.newChat)
  const showToast = useUi(s => s.showToast)
  const tool = toolDetail(ctx.data, toolKey)
  const view = toolView(ctx, toolKey)
  const { name } = tool
  const who = manage ? 'admin' : 'member'
  const [tab, setTab] = useToolTab()
  const paused = !!ctx.agent.toolPaused[toolKey]
  // A person's pause speaks first, even while the login is also broken (view.ts `noticeOf`): that shows once it's resumed.
  const held = paused && (view.state === 'paused' || view.state === 'disconnected')
  const lost = view.state === 'disconnected' && !held
  const { working, resume, disconnectButton, pauseButton, confirm } = useControls({ toolKey, name, paused })
  const isShopify = toolKey === 'shopify'
  const shopify = useShopifyActions(isShopify)
  const list = shopify.state.status === 'ready' ? shopify.state.list : null
  const customers = useCustomerDetailsLevel()

  const [signingIn, setSigningIn] = useState(false)
  useResetOnRestore(() => setSigningIn(false))
  const signsIn = agent.signsInBuiltIns()
  const connect = async (label: string) => {
    setSigningIn(true)
    if (!(await connectTool(toolKey, label, (text, tier) => showToast(text, { icon: 'info', tier })))) setSigningIn(false)
  }

  /** A notice whose fix is a login: ours to renew where the brand can't sign in itself. */
  const login = (n: Notice, doing: string): PageNotice => ({
    ...n, hooks: { 'data-tool-notice': true }, disabled: working !== null,
    ...(manage && !signsIn ? { action: null, hint: LOGIN_BY_US } : { onAct: () => { void connect(n.action!) }, doing: signingIn ? doing : undefined }),
  })
  const notice: PageNotice | null = lost
    ? { ...login(signInEnded(who, name, admins), 'Opening the sign-in'), ...(manage && signsIn && tool.canDisconnect ? { hint: "If that doesn't work, disconnect it, then connect again." } : {}) }
    : held
      ? { ...pausedNotice(who, name, admins), hooks: { 'data-tool-notice': true }, onAct: resume, disabled: working !== null, doing: working === 'pause' ? 'Resuming' : undefined }
      : view.state === 'off'
        ? login({ icon: 'link_off', title: `${name} isn't connected yet`, text: "Inhouse can't read it until it connects.", ask: manage ? 'signin' : 'none', action: manage ? 'Connect' : null, who: manage ? null : askAdmins(admins) }, 'Connecting')
        : null

  const connected = view.state === 'connected' || held
  const facts: DetailFact[] = [{ label: 'Status', value: <span data-tool-status>{held ? 'Paused' : lost ? 'Sign-in ended' : view.statusText}</span> }]
  if (connected && tool.since !== undefined) facts.push({ label: 'Since', value: fmtDay(tool.since, display()) })
  facts.push({ label: 'Used by', value: 'Whole team' }, { label: 'Actions', value: 'Kept up to date by Inhouse' })
  if (view.lastRead !== null) facts.push({ label: 'Last read', value: view.lastRead })

  const reads = view.abilities.find(ab => ab.key === 'read')!
  // Only while Inhouse can use it now: otherwise the notice says why not, and the page makes no claim beside it.
  const usable = view.state === 'connected'
  const drafts = view.abilities.find(ab => ab.key === 'draft')
  const can: CanLine[] = !usable ? []
    : isShopify
      ? list === null ? [] : canLines([...list.reads.map(r => ({ title: r.title, level: r.customerDetails ? customers : 'allow' })), ...list.writes.map(w => ({ title: w.title, level: levelOf(w) }))], list.writes.length > 0, name)
      : reads.tag === 'On' ? [{ key: 'allow', icon: 'check_circle', title: 'On its own', text: reads.text, count: null }, ...(!tool.acts ? [readOnlyLine(name)] : drafts?.tag === 'On' ? [{ key: 'approve' as const, icon: 'front_hand', title: 'Asks first', text: drafts.text, count: null }] : [])] : []
  const unread = !isShopify || list !== null ? undefined
    : shopify.state.status === 'error' ? <LoadError what="Shopify's actions" error={shopify.state.error} onRetry={shopify.retry} />
      : <p role="status" className="text-sm text-muted-foreground">Reading its actions.</p>

  return (
    <>
      <ConnectorPage name={name} mark={<LogoTile k={toolKey} size="xl" className="rounded-plugin-card border-0 shadow-plugin-ring" />} about={tool.desc}
        actions={<>
          {manage && tool.canDisconnect && disconnectButton}
          {manage && view.state === 'connected' && pauseButton}
          {view.state === 'connected' && <Button size="lg" aria-label={`Ask about ${name}`} onClick={() => newChat(`In ${name}, `)}><Icon name="chat_bubble" size={18} />Ask</Button>}
        </>}
        notice={notice}
        problem={tool.revokeFailed && <p data-revoke-failed className="mt-6.5 text-sm text-pretty text-warning-text">{`${name}'s access wasn't removed on its side when it was last disconnected. Remove the app there too.`}</p>}
        tab={tab} onTab={setTab} questions={view.examples} onAsk={q => { void ask(q) }}
        can={can} waiting={usable ? unread : undefined}
        facts={facts} note={isShopify ? SHOPIFY_NOTE : undefined} skills={skills}
        permissions={!isShopify ? undefined : {
          count: list === null || !usable ? undefined : list.reads.length + list.writes.length,
          edits: list?.can.edit === true, ask: list === null || list.can.edit ? null : askAdmins(admins, 'change one'), asksFirst: ASK_FIRST_MEANS,
          body: unread ?? <ShopifyPermissions list={list!} busy={shopify.busy} pick={shopify.pick} limit={shopify.limit} onForm={shopify.onForm} readTag={held ? 'Paused' : reads.tag} />,
        }} />
      {shopify.question}
      {confirm}
    </>
  )
}
