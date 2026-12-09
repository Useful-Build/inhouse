// A vendor's whole API listed as MCP tools, shaped like the big real catalogs (tests only). Klaviyo's remote server lists
// about 350 tools generated from its OpenAPI document with every `$ref` written out in place, so each tool carries a
// JSON:API input schema (filters, sparse fields, a `data.attributes` body) and an output schema of the resource it
// answers; Gorgias lists about 250 smaller ones. Deterministic: the same arguments give the same tools, byte for byte.
import type { Tool } from '@modelcontextprotocol/client'

const VERBS = ['get', 'list', 'create', 'update', 'delete', 'query', 'bulk_create', 'add', 'remove', 'assign'] as const
const RESOURCES = [
  'accounts', 'campaigns', 'campaign_messages', 'catalog_items', 'catalog_variants', 'catalog_categories', 'coupons', 'coupon_codes',
  'events', 'flows', 'flow_actions', 'flow_messages', 'forms', 'images', 'lists', 'metrics', 'profiles', 'push_tokens', 'reviews',
  'segments', 'tags', 'tag_groups', 'templates', 'universal_content', 'webhooks', 'locations', 'custom_objects', 'data_sources',
  'tickets', 'customers', 'macros', 'rules', 'satisfaction_surveys', 'integrations', 'views', 'teams', 'users', 'jobs', 'widgets',
] as const

/** One attribute of a resource, as an OpenAPI generator writes it: a type, a format or enum, and a sentence. */
function attribute(resource: string, i: number): Record<string, unknown> {
  const description = `The ${resource.replaceAll('_', ' ')} field number ${i}, as the API returns it. Read-only fields are ignored on create and update.`
  switch (i % 4) {
    case 0: return { type: 'string', description }
    case 1: return { type: 'string', format: 'date-time', description }
    case 2: return { type: 'string', enum: ['draft', 'scheduled', 'sending', 'sent', 'cancelled', 'archived'], description }
    default: return { type: ['integer', 'null'], description }
  }
}

/** A resource's attributes: `n` of them, with one nested object the way a JSON:API body nests them. */
function attributes(resource: string, n: number): Record<string, unknown> {
  const props: Record<string, unknown> = Object.fromEntries(Array.from({ length: n }, (_, i) => [`${resource}_field_${i}`, attribute(resource, i)]))
  props.tracking_options = { type: 'object', description: 'How links and opens are tracked.', properties: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`option_${i}`, attribute('tracking', i)])) }
  return props
}

/** Tool `i` of the catalog: the name the vendor gives it, a description, and its schemas (`attrs` attributes each). */
function catalogTool(prefix: string, i: number, attrs: number, output: boolean): Tool {
  const verb = VERBS[i % VERBS.length]!
  const resource = RESOURCES[Math.floor(i / VERBS.length) % RESOURCES.length]!
  const name = `${prefix}_${verb}_${resource}${i >= VERBS.length * RESOURCES.length ? `_${i}` : ''}`
  const n = attrs + (i % 7) * 3
  const body = { type: 'object', description: 'The request body.', properties: { data: { type: 'object', properties: { type: { type: 'string', enum: [resource] }, id: { type: 'string' }, attributes: { type: 'object', properties: attributes(resource, n) } }, required: ['type'] } } }
  const inputSchema = {
    type: 'object',
    properties: {
      model: { type: 'string', enum: ['claude', 'gpt', 'gemini', 'other'], description: 'The model calling the tool.' },
      filter: { type: ['string', 'null'], description: 'A filter in the API\'s filter syntax, such as equals(status,"sent").' },
      fields: { type: 'array', items: { type: 'string', enum: Array.from({ length: Math.min(n, 30) }, (_, k) => `${resource}_field_${k}`) }, description: 'Only these fields are returned.' },
      page_cursor: { type: ['string', 'null'], description: 'Where the next page starts.' },
      ...(verb === 'create' || verb === 'update' || verb === 'bulk_create' ? { body } : {}),
    },
    required: ['model'],
  }
  const tool: Tool = {
    name,
    description: `${verb.replaceAll('_', ' ')} ${resource.replaceAll('_', ' ')}. Returns the matching records with the fields you ask for. Use the filter to narrow them and the page cursor for more.`,
    inputSchema: inputSchema as Tool['inputSchema'],
    annotations: { readOnlyHint: verb === 'get' || verb === 'list' || verb === 'query' },
  }
  if (output) {
    tool.outputSchema = {
      type: 'object',
      properties: {
        data: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' }, id: { type: 'string' }, attributes: { type: 'object', properties: attributes(resource, n * 2) }, links: { type: 'object', properties: { self: { type: 'string', format: 'uri' } } } } } },
        links: { type: 'object', properties: { self: { type: 'string' }, next: { type: ['string', 'null'] }, prev: { type: ['string', 'null'] } } },
      },
    } as Tool['outputSchema']
  }
  return tool
}

/**
 * A catalog of `count` tools named `<prefix>_<verb>_<resource>`. `attrs`: the attributes each resource starts from (more
 * means bigger schemas); `output`: each tool also carries the output schema of what it answers.
 */
export function vendorCatalog(o: { prefix: string; count: number; attrs: number; output: boolean }): Tool[] {
  return Array.from({ length: o.count }, (_, i) => catalogTool(o.prefix, i, o.attrs, o.output))
}

/** Klaviyo's remote server: about 350 tools with input and output schemas, past 4 MiB in one `tools/list` page. */
export const KLAVIYO_LIKE = { prefix: 'klaviyo', count: 347, attrs: 22, output: true } as const
/** Gorgias's server: about 250 tools with input schemas only. */
export const GORGIAS_LIKE = { prefix: 'gorgias', count: 250, attrs: 6, output: false } as const

/** A `tools/list` answer holding every tool in one page, as JSON-RPC for request `id`. */
export const listAnswer = (id: unknown, tools: readonly Tool[]): string =>
  JSON.stringify({ jsonrpc: '2.0', id, result: { resultType: 'complete', ttlMs: 0, cacheScope: 'public', tools } })

/** The kinds of segment condition Mailchimp's campaign body takes (`recipients.segment_opts.conditions`): 41 of them. */
const SEGMENT_CONDITIONS = [
  'Aim', 'Automation', 'CampaignPoll', 'Conversation', 'Date', 'EmailClient', 'Language', 'Mergefield', 'SelectMergefield', 'NumberMergefield',
  'AddressMergefield', 'ZipMergefield', 'BirthdayMergefield', 'Website', 'Ecommerce', 'EcommerceCategory', 'EcommerceNumber', 'EcommercePurchased',
  'EcommerceSpent', 'EcommerceStore', 'GoalActivity', 'GoalTimestamp', 'FuzzySegment', 'StaticSegment', 'IPGeoCountryState', 'IPGeoIn', 'IPGeoInZip',
  'IPGeoUnknown', 'IPGeoZip', 'SocialAge', 'SocialGender', 'SocialInfluence', 'SocialNetworkMember', 'SocialNetworkFollow', 'MemberRating',
  'SignupSource', 'SurveyMonkey', 'VIP', 'Interests', 'EcommerceProductActivity', 'SmsSubscriber',
] as const

/** `n` fields of one part of the body, each a typed field with a sentence, the way Mailchimp's reference writes them. */
const fields = (part: string, n: number): Record<string, unknown> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`${part}_${i}`, i % 3 === 0 ? { type: 'boolean', description: `Whether ${part} option ${i} is on for this campaign.` } : i % 3 === 1 ? { type: 'string', title: `${part} ${i}`, description: `The ${part} setting ${i}, shown to subscribers where the template places it.` } : { type: 'integer', description: `The ${part} count ${i}.` }]))

/**
 * The input of Mailchimp's campaign create (`post_campaigns`) or edit (`patch_campaigns_id`, with the campaign's id), as
 * its MCP server lists it from the Marketing API: the body's parts, and the 41 segment condition types as a real
 * `oneOf` (the API document marks them `x-oneOf`). 232 property entries (231 for the edit without `type` and
 * `content_type`, plus its id), 8 levels and about 40 KB, the same as measured from the API document.
 */
export function mailchimpCampaignInput(edit: boolean): Record<string, unknown> {
  const condition = (kind: string, i: number) => ({
    type: 'object',
    title: `${kind} Segment`,
    description: `Segment by ${kind.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}.`,
    required: ['field', 'op', 'value'],
    properties: {
      condition_type: { type: 'string', enum: [kind] },
      field: { type: 'string', title: 'Segment Field', description: `The ${kind} field to segment on, such as a merge field's tag or an interest category's id.` },
      op: { type: 'string', title: 'Segment Operator', enum: ['is', 'not', 'contains', 'notcontain', 'starts', 'ends', 'greater', 'less', 'blank', 'blank_not'].slice(0, 2 + (i % 9)), description: 'How the field is compared with the value: one of the operators this condition type allows.' },
      value: kind === 'Interests'
        ? { type: 'array', title: 'Segment Value', description: 'The interest ids the member has, or hasn\'t.', items: { type: 'string' } }
        : { type: 'string', title: 'Segment Data', description: 'The value the field is compared with, or the id of the campaign, store, goal or list it names.' },
      ...(i >= 3 ? {} : { extra: { type: 'string', description: 'A second value, for conditions that take a range or a unit.' } }),
    },
  })
  return {
    type: 'object',
    required: edit ? ['campaign_id', 'settings'] : ['type'],
    properties: {
      ...(edit
        ? { campaign_id: { type: 'string', description: 'The unique id for the campaign.' } }
        : { type: { type: 'string', enum: ['regular', 'plaintext', 'absplit', 'rss', 'variate'], description: 'There are four types of campaigns you can create in Mailchimp. A/B Split campaigns have been deprecated and variate campaigns should be used instead.' } }),
      recipients: {
        type: 'object',
        title: 'List',
        description: 'List settings for the campaign.',
        required: ['list_id'],
        properties: {
          list_id: { type: 'string', description: 'The unique list id.' },
          segment_opts: {
            type: 'object',
            title: 'Segment Options',
            description: 'An object representing all segmentation options. This object should contain a `saved_segment_id` to use an existing segment, or you can create a new segment by including both `match` and `conditions` options.',
            properties: {
              saved_segment_id: { type: 'integer', description: 'The id for an existing saved segment.' },
              prebuilt_segment_id: { type: 'string', description: 'The prebuilt segment id, if a prebuilt segment has been designated for this campaign.' },
              match: { type: 'string', enum: ['any', 'all'], description: 'Segment match type.' },
              conditions: { type: 'array', title: 'Segment Type', description: 'Segment match conditions. There are multiple possible types.', items: { oneOf: SEGMENT_CONDITIONS.map(condition) } },
            },
          },
        },
      },
      settings: { type: 'object', title: 'Campaign Settings', description: 'The settings for your campaign, including subject, from name, reply-to address, and more.', properties: fields('settings', 15) },
      variate_settings: { type: 'object', title: 'Multivariate Settings', description: 'The settings specific to A/B test campaigns.', required: ['variate_0'], properties: { ...fields('variate', 3), subject_lines: { type: 'array', items: { type: 'string' } }, send_times: { type: 'array', items: { type: 'string', format: 'date-time' } }, from_names: { type: 'array', items: { type: 'string' } } } },
      tracking: { type: 'object', title: 'Campaign Tracking Options', description: 'The tracking options for a campaign.', properties: { ...fields('tracking', 7), salesforce: { type: 'object', properties: fields('salesforce', 2) }, capsule: { type: 'object', properties: fields('capsule', 1) } } },
      rss_opts: { type: 'object', title: 'RSS Options', description: 'RSS options for a campaign.', required: ['rss_0', 'rss_1'], properties: { ...fields('rss', 3), schedule: { type: 'object', properties: { ...fields('schedule', 3), daily_send: { type: 'object', properties: fields('day', 7) } } } } },
      social_card: { type: 'object', title: 'Campaign Social Card', description: 'The preview for the campaign, rendered by social networks like Facebook and Twitter.', properties: fields('social', 3) },
      ...(edit ? {} : { content_type: { type: 'string', enum: ['template', 'multichannel'], description: 'How the campaign\'s content is put together.' } }),
    },
  }
}
