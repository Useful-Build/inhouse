// Slack's hosted MCP server on the runtime connection model: the brand connects it by address with its own registered
// Slack app (Slack has no Dynamic Client Registration, so detect answers `signin_needs_app` and an Admin gives the app's
// client id and secret). Every upstream tool is listed; the review below classes the ones it knows, and any other is a
// `write` (Needs approval on connect).
// Docs read 2026-12-08: https://docs.slack.dev/ai/slack-mcp-server/ (endpoint https://mcp.slack.com/mcp, streamable
// HTTP, no DCR, user token flow v2_user/authorize then oauth.v2.user.access, one scope group per tool). The resource
// metadata's `resource` is https://mcp.slack.com, without the endpoint's path. Tool and argument names follow the
// reviewed `tools/list` of the static connector this replaced (removed in open-tools T3b).
//
// Never a direct message, and public channels only unless the deployment turns on `privateSearch`:
// - the scopes: no `im:*`, `mpim:*`, `search:read.im` or `search:read.mpim` is ever asked, so Slack itself refuses a DM;
//   `groups:history` and `search:read.private` only under `privateSearch`;
// - the hidden tools: `slack_search_public_and_private` exists to read private channels, so it is hidden unless
//   `privateSearch` shows it; `slack_read_file` reads a file by id wherever it was shared, DMs included;
// - the fixed arguments: each channel-type argument the server takes is set to public channels (and private ones only
//   on the private search), so a caller's `im` or `mpim` never reaches Slack;
// - the rules: a channel id is a public channel's `C` (and a legacy private channel's `G` only under `privateSearch`),
//   never a DM's `D` or a user's `U`/`W`, which would open a DM; every write that names a channel (a message, a draft, a
//   reaction, a file shared) names a `C` channel only. Slack's file upload shares to a channel only when the caller
//   names one, so that rule holds only when it is sent;
// - the declared arguments: a call sends only the arguments the tool's own schema declares, so an argument the review
//   never saw (a `channel_types` of `im`, say) is refused before it leaves;
// - the public channel: a newer private channel can carry a `C` id, so every write naming a channel, and every read
//   naming one unless `privateSearch` is on, first asks Slack's `conversations.info` and leaves only for a public one;
// - the workspace: the connection is pinned to the Slack workspace (team) of its first sign-in; a later sign-in to
//   another one is refused.
// The send tool is class `send` (Ask each time on connect); every other write is a `write` (Needs approval).
import type { McpManifest } from './types'

/** A public channel's id. */
const CHANNEL = 'C[A-Z0-9]{2,20}'
/** A public channel's id, or a legacy private channel's `G`: the reads under `privateSearch` only. */
const PRIVATE_CHANNEL = '[CG][A-Z0-9]{2,20}'
/** A write names a public channel's id only. */
const POST_CHANNEL = 'C[A-Z0-9]{8,20}'

export const SLACK_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.slack.com/mcp',
  settings: {},
  tools: {
    slack_search_public: 'read',
    slack_search_public_and_private: 'read',
    slack_search_channels: 'read',
    slack_search_users: 'read',
    slack_read_channel: 'read',
    slack_read_thread: 'read',
    slack_list_user_channels: 'read',
    slack_list_channel_members: 'read',
    slack_read_user_profile: 'read',
    slack_send_message: 'send',
    slack_schedule_message: 'write',
    slack_send_message_draft: 'write',
    slack_add_reaction: 'write',
    slack_create_conversation: 'write',
    slack_create_canvas: 'write',
    slack_update_canvas: 'write',
    slack_create_list: 'write',
    slack_update_list: 'write',
    slack_add_list_record: 'write',
    slack_update_list_record: 'write',
    slack_get_file_upload_url: 'write',
    slack_complete_file_upload: 'write',
  },
  hidden: ['slack_search_public_and_private', 'slack_read_file'],
  fixed: {
    slack_search_public: { response_format: 'concise' },
    slack_search_public_and_private: { response_format: 'concise', channel_types: 'public_channel,private_channel' },
    slack_search_channels: { channel_types: 'public_channel', include_archived: false },
    slack_read_channel: { response_format: 'concise', limit: 25 },
    slack_read_thread: { response_format: 'concise', limit: 25 },
    slack_list_user_channels: { types: 'public_channel', exclude_archived: true },
  },
  // Slack's search tools take `keywords`, a list (docs.scalekit.com/agentkit/connectors/slackmcp, read 2026-12-22:
  // Slack's own page gives no input schema, so the connected tool's stored schema decides).
  words: { slack_search_public: 'keywords', slack_search_public_and_private: 'keywords', slack_search_channels: 'keywords' },
  rules: {
    // Its own schema may declare a channel type: public channels only, if one is sent.
    slack_search_public: { channel_types: { pattern: 'public_channel', optional: true } },
    slack_read_channel: { channel_id: CHANNEL },
    slack_read_thread: { channel_id: CHANNEL },
    slack_list_channel_members: { channel_id: CHANNEL },
    slack_send_message: { channel_id: POST_CHANNEL },
    slack_schedule_message: { channel_id: POST_CHANNEL },
    slack_send_message_draft: { channel_id: POST_CHANNEL },
    slack_add_reaction: { channel_id: POST_CHANNEL },
    slack_get_file_upload_url: { channel_id: { pattern: POST_CHANNEL, optional: true } },
    slack_complete_file_upload: { channel_id: { pattern: POST_CHANNEL, optional: true } },
  },
  declaredArgsOnly: true,
  resource: 'https://mcp.slack.com',
  scopes: [
    'search:read.public', 'search:read.users', 'channels:read', 'channels:history', 'users:read',
    'chat:write', 'reactions:write', 'channels:write', 'canvases:write', 'lists:write', 'files:write',
  ],
  policies: {
    privateSearch: {
      scopes: ['search:read.private', 'groups:history'],
      shows: ['slack_search_public_and_private'],
      rules: {
        slack_read_channel: { channel_id: PRIVATE_CHANNEL },
        slack_read_thread: { channel_id: PRIVATE_CHANNEL },
        slack_list_channel_members: { channel_id: PRIVATE_CHANNEL },
      },
    },
  },
  era: 'legacy',
  publicChannel: { arg: 'channel_id', readsPrivateUnder: 'privateSearch' },
  pinTeam: true,
  // https://docs.slack.dev/reference/methods/auth.revoke (read 2026-12-08): Slack's metadata names no revocation endpoint.
  bearerRevoke: 'https://slack.com/api/auth.revoke',
}
