// The first segment of each page's hash (`#/tools/...`). Its own file so the breadcrumbs take the words without the app.
import type { Page } from '../state/store-types'

export const PAGE_SLUG: Record<Page, string> = { today: 'today', library: 'library', chats: 'chats', approvals: 'approvals', routines: 'routines', activity: 'activity', apps: 'tools', app: 'tools', connect: 'tools', skills: 'skills', skill: 'skills', memory: 'memory', usage: 'usage', results: 'results', settings: 'settings' }
