// Why the hub refused a Shopify setting's write after reading the current value: `already` (it has the value asked for) or
// `changed` (it is neither that nor the value the write starts from). Both are `upstream_rejected` with that detail
// (hub/packs/ecommerce-shopify/write/ops/product.ts), which `hubError` (hub/index/errors.ts) puts after the code's fixed
// text. Nothing was sent. No imports: the server and the hub's own test (hub/outbox-entry/shopify-product.test.ts, which
// drives the hub's real answers through this) share it.
export type SettingRefusal = 'already' | 'changed'
const MESSAGE = /^upstream rejected the request: (already|changed)$/

/** Which of the two, or null for any other answer. */
export const settingRefusalOf = (code: string, message: string | undefined): SettingRefusal | null =>
  code === 'upstream_rejected' && message !== undefined ? (MESSAGE.exec(message)?.[1] as SettingRefusal | undefined) ?? null : null
