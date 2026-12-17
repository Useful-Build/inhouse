// Notion's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from Notion's tool pages, one per area (https://developers.notion.com/docs/mcp-supported-tools
// links them: tools-search, tools-comments, tools-pages, tools-databases, tools-files, tools-skills-agents and
// tools-calendars under https://developers.notion.com/guides/mcp/; 66 tools). A read only where the page says it reads.
// `send` for a calendar event made or moved (its guests are invited); `destructive` for each delete (to Trash) and a
// cancelled event; every other change a `write`. A tool the pages don't name asks (connections/defaults.ts).
import { classes, type McpManifest } from './types'

export const NOTION_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.notion.com/mcp',
  settings: {},
  // Link hosts (https://developers.notion.com/reference/page, read 2026-12-17): a page's `url` is `https://app.notion.com/p/...`; its `public_url` on `*.notion.site` is a published site, so not listed.
  linkHosts: ['app.notion.com'],
  tools: classes({
    read: [
      'notion-search', 'notion-connector-search', 'notion-fetch', 'notion-list-pages', 'notion-list-page-backlinks',
      'notion-query-meeting-notes', 'notion-get-self', 'notion-get-teams', 'notion-get-groups', 'notion-get-users',
      'notion-get-tool-access', 'notion-get-version-changes', 'notion-view-version', 'notion-get-comments',
      'notion-get-suggested-edit', 'notion-get-async-task', 'notion-query-data-sources', 'notion-download-attachment',
      'notion-get-file-download-urls', 'notion-download-skill', 'notion-get-enabled-skills', 'notion-memory-search',
      'notion-search-agents', 'notion-query-sessions', 'notion-search-sessions', 'notion-get-session-status',
      'notion-wait-session', 'notion-list-session-events', 'notion-read-session-event', 'notion-calendar-list-calendars',
      'notion-calendar-list-events', 'notion-calendar-list-coworkers-events', 'notion-calendar-list-calendar-resources',
      'notion-calendar-list-contacts',
    ],
    write: [
      'notion-restore-version', 'notion-restore-pages', 'notion-create-comment', 'notion-update-comment',
      'notion-set-discussion-resolved', 'notion-set-comment-reaction', 'notion-create-suggested-edit',
      'notion-resolve-suggested-edit', 'notion-create-pages', 'notion-update-page', 'notion-move-pages', 'notion-duplicate-page',
      'notion-create-database', 'notion-update-data-source', 'notion-create-view', 'notion-update-view',
      'notion-create-file-upload', 'notion-create-attachment', 'notion-create-folder', 'notion-update-folder',
      'notion-convert-page-to-skill', 'notion-upload-skill', 'notion-update-enabled-skills', 'notion-spawn-session',
      'notion-send-message-to-session', 'notion-stop-session',
    ],
    send: ['notion-calendar-create-events', 'notion-calendar-update-events'],
    destructive: ['notion-delete-comment', 'notion-delete-pages', 'notion-delete-databases', 'notion-calendar-cancel-events'],
  }),
}
