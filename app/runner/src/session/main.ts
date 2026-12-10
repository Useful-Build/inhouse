// The session process entry, spawned by the root runner as the session's own OS user with `sessionEnv()` as its whole
// environment and the local channel (its fds 3 and 4; src/session/channel.ts) as its only link to the root.
// It holds no token. Logs go to stderr; nothing on stdout or stderr is read as the channel.
import { productionQueryGuards } from '../server/production.ts'
import { openRootChannel } from './channel.ts'
import { existsSync } from 'node:fs'
import { createPreview, SOFFICE } from '../files/convert.ts'
import { runSession, type QueryFn } from './core.ts'
import type { StartupFn } from './spare.ts'

process.umask(0o077) // first: what this process, the CLI and Bash write (in /tmp too) is the session's alone
// The SDK calls process.report.getReport(), which reverse-resolves every open socket and, with internet off, waits on
// DNS timeouts (60 to 140 s per query()). Must be set before the SDK loads.
// (@types/node doesn't declare it yet.)
;(process.report as typeof process.report & { excludeNetwork: boolean }).excludeNetwork = true

// The guards first: without them nothing else happens.
const guards = productionQueryGuards()
const channel = openRootChannel()
const { query, startup } = await import('@anthropic-ai/claude-agent-sdk')

// The loopback proxy (sessionEnv() sets it): the store and files routes, with no token here.
const proxyUrl = process.env.INHOUSE_PROXY_URL
if (!proxyUrl) throw new Error('INHOUSE_PROXY_URL is not set')

// Saved decks get a PDF preview where the image has LibreOffice (src/files/convert.ts); one session is one run. The
// private copy goes in the session's HOME: this process writes it, the agent's Bash only reads it (guards/options.ts).
const home = process.env.HOME
if (!home) throw new Error('HOME is not set')
const preview = existsSync(SOFFICE) ? createPreview({ log: (e) => process.stderr.write(`${JSON.stringify(e)}\n`), tmp: home }) : null

await runSession({ channel, query: query as QueryFn, startup: startup as StartupFn, guards, cwd: process.cwd(), env: process.env, io: { fetch, proxyUrl }, preview })
// Flush the terminal event, then go: the root decides the run's end once this process and its pipes have closed.
await channel.close()
process.exit(0)
