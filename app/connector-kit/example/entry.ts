// The example's catalog entry (Stage 1 M4-P2, N50): the config the Inhouse team reviews in a connector's own Lane 4 PR.
// Here it is the fixture REST API's, so `hosts` is the test fixture's only (test/upstreams/rest/server.ts). The hub lists it
// in the TEST build alone (hub/testing/connectors.ts): the deployable catalog (hub/connections/connector.ts BUILT_CONNECTORS)
// stays empty, so no egress host is added in code until a real connector's PR adds one.
import type { BuiltConnector } from '../../hub/connections/connector-gate'
import { CONNECTOR_SOURCE } from './source'

export const EXAMPLE_CONNECTOR: BuiltConnector = {
  id: 'fixture-rest',
  hosts: ['rest.mcp-fixtures.example.com'],
  key: { header: 'Authorization', prefix: 'Bearer ' },
  source: CONNECTOR_SOURCE,
}
