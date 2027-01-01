import { Component, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { agent, demo as demoControls } from './agent'
import { hasHeldFiles } from './state/pending-files'
import { useUi } from './state/store'
import { SUPPORT_LINE } from '../shared/support-contact'
import { Button } from './ui'
import { hashBar } from './shell/hash-bar'
import { demoCrash, reportError } from './report-error'

/** Last line of defence: a short message and a way out, instead of a white screen. Reload keeps every change but an attached file. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  componentDidCatch(error: unknown) {
    console.error('Inhouse: the app crashed.', error)
    reportError('boundary', error)
  }

  reload = () => location.reload()

  reset = () => {
    try { useUi.getState().resetDemo() }
    finally {
      hashBar.replace('#/today')
      location.reload()
    }
  }

  render() {
    if (!this.state.failed) return this.props.children
    // Reset demo (it clears every change) only for the demo's presenter.
    const demo = demoControls !== null && new URLSearchParams(location.search).has('demo')
    return (
      <div role="alert" className="box-border flex min-h-dvh flex-col items-center justify-center gap-1.5 bg-background p-6 text-center">
        <h1 className="text-2xl font-medium tracking-heading">Something went wrong.</h1>
        <p className="max-w-90 text-base text-foreground-3">Reload to carry on. {keptWords()}</p>
        <div className="mt-3.5 flex flex-wrap justify-center gap-2">
          <Button onClick={this.reload} size="lg">Reload</Button>
          {demo && <Button variant="ghost" onClick={this.reset} size="lg">Reset demo</Button>}
        </div>
        <p data-support-line className="mt-3 max-w-90 text-sm text-pretty text-foreground-3">{SUPPORT_LINE}</p>
      </div>
    )
  }
}

/** What a reload keeps. The saved session holds no file, so an attached one is lost. */
const keptWords = () => (hasHeldFiles() ? "Your other changes are kept, but an attached file won't be." : 'Your changes are kept.')

/** A failed page file: only a reload fixes it, and offline that has to wait. */
function ChunkMessage() {
  const offline = useSyncExternalStore(agent.subscribe, agent.offline)
  return <>This page didn't load. {offline ? "You're offline, so reload once you're back online." : 'The rest of the app still works.'} {keptWords()}</>
}

/** Throws while rendering, for the E2E specs only: `?demo&crash=screen`. */
function DemoCrash(): never {
  throw new Error('Demo crash for qa.person@example.com with token=demo0123456789abcdefghijklmn on https://inhouse.example/p?secret=1#frag')
}

/** A lazy screen's file that failed to load: Try again can't fix it (React keeps the failed import), a reload can. */
const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Unable to preload/i

/**
 * Around each screen (App.tsx, keyed by page), so one broken screen leaves the sidebar, top bar and windows working.
 * Going to another page remounts it; moving to another tool, chat or settings tab (`resetKey`) clears the error
 * without remounting a healthy screen.
 */
export class RouteBoundary extends Component<{ children: ReactNode; name: string; resetKey: string }, { failed: boolean; chunk: boolean }> {
  state = { failed: false, chunk: false }

  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.retry()
  }

  static getDerivedStateFromError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return { failed: true, chunk: CHUNK_ERROR.test(message) }
  }

  componentDidCatch(error: unknown) {
    console.error(`Inhouse: the ${this.props.name} screen crashed.`, error)
    reportError('route', error)
  }

  retry = () => this.setState({ failed: false, chunk: false })

  render() {
    if (!this.state.failed) return <>{demoCrash() === 'screen' && <DemoCrash />}{this.props.children}</>
    return (
      <div role="alert" className="flex flex-col items-center gap-1.5 px-6 py-16 text-center">
        <h2 className="text-2xl font-medium tracking-heading">Something went wrong.</h2>
        <p className="max-w-90 text-base text-foreground-3">
          {this.state.chunk ? <ChunkMessage /> : "This page didn't load. The rest of the app still works, and your changes are kept."}
        </p>
        <div className="mt-3.5 flex flex-wrap justify-center gap-2">
          {this.state.chunk
            ? <Button onClick={() => location.reload()} size="lg">Reload</Button>
            : <Button onClick={this.retry} size="lg">Try again</Button>}
        </div>
        <p data-support-line className="mt-3 max-w-90 text-sm text-pretty text-foreground-3">{SUPPORT_LINE}</p>
      </div>
    )
  }
}
