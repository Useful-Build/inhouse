// Xero's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// No tool is classed yet, so every tool is a `write` (Off on connect) until the review classes the list a live sign-in reads.
import type { McpManifest } from './types'

export const XERO_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.xero.com/mcp',
  settings: {},
  tools: {},
  // Its `scopes_supported` less `accounting.settings`, the one write scope: the catalog offers it as reads only, so a
  // sign-in never asks to change a ledger's settings (read 2026-12-08).
  scopes: [
    'openid', 'profile', 'email', 'offline_access', 'accounting.settings.read', 'accounting.reports.balancesheet.read',
    'accounting.reports.profitandloss.read', 'accounting.invoices.read', 'accounting.reports.aged.read',
    'accounting.reports.tenninetynine.read', 'accounting.contacts.read', 'accounting.banktransactions.read', 'accounting.payments.read',
  ],
}
