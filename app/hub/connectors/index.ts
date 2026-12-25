// The hub's connector list: the packs' connectors first, from their registry (hub/packs/installed.ts), then code mode.
// It's a file, not a directory scan, because Workers bundles need static imports; registry/registry.test.ts fails when
// a connector's route.ts on disk isn't listed here.
import { PACK_CONNECTORS } from '../packs/installed'
import { codeModeConnector } from '../codemode/route'

export const connectors = [...PACK_CONNECTORS, codeModeConnector] as const
