import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './lib/theme'
import App from './App.tsx'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { TooltipProvider } from '@/components/ui/tooltip'
import { installErrorReporting } from './report-error'
import { agent, demo } from './agent'
import { installReleaseReload } from './shell/release-reload'
import { SIDEBAR_WIDTH, readWidth, showSidebarWidth } from './state/pane-width'

installErrorReporting()

showSidebarWidth(readWidth(SIDEBAR_WIDTH))
// The product's first reads (`/api/me` first) leave now, not when React has rendered and subscribed: the app's first
// listener starts them once and a second changes nothing.
if (demo === null) {
  agent.subscribe(() => {})
  installReleaseReload()
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </ErrorBoundary>
  </StrictMode>,
)
