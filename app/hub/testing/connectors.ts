// The built connectors the TEST build carries beside the (empty) deployable catalog (Stage 1 M4-P2, N50): the kit's worked
// example, whose one host is the REST fixture's (test/upstreams/rest/server.ts). Imported only inside the guarded branch
// `if (__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1')` (signin/signin.ts, oauth/entry.ts), so the deployable bundle
// drops it with the example's source. scripts/check-hub-build.mjs fails a deployable bundle that carries anything from
// app/connector-kit/.
import { EXAMPLE_CONNECTOR } from '../../connector-kit/example/entry'
import type { BuiltConnector } from '../connections/connector-gate'

export const TEST_CONNECTORS: readonly BuiltConnector[] = [EXAMPLE_CONNECTOR]
