// Registry (Stage 1 M7, N75, N79): the packs' Durable Object classes, read only by hub/index/index.ts, which re-exports
// each by name (never `export *`: the workers test pool reads the main module's named exports). The class names, their
// bindings and migration tags are saved names (N76) and never change. Kept apart from the other registries on purpose:
// a pack's write object imports signin/signin.ts, which imports the connector list (the cycle in N75).
export { ShopifyWriteSignIn } from '../connectors/shopify/write/signin'
