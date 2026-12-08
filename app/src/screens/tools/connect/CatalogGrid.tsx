// The catalog's "Connect a tool" grid: the well-known tools a brand connects in one click, above the paste-an-address
// ladder. A card's Connect starts the same ladder at its exact address (shared/catalog.ts), so a catalog tool is checked,
// signed in to and reviewed exactly as a pasted one. Part of the connect page's chunk: nothing here reaches Today's load.
import { SEES_AS_ONE_LINE } from '../../../../shared/catalog'
import type { CatalogEntry } from '../../../../shared/catalog'
import { Button, CardGrid, LogoTile, SectionHeader } from '../../../ui'
import type { WhoUses } from './flow'

/** `who`: the page's Who uses it pick. A tool that sees as one sign-in warns only when the whole brand would use it. */
export function CatalogGrid({ entries, busy, onConnect, who }: { entries: readonly CatalogEntry[]; busy: boolean; onConnect: (e: CatalogEntry) => void; who: WhoUses }) {
  if (entries.length === 0) return null
  return (
    <section aria-labelledby="catalog-title" className="mt-6">
      <SectionHeader id="catalog-title" title="Popular tools" className="mb-1.5" />
      <CardGrid size="lg" variant="rows">
        {entries.map(e => (
          <div key={e.key} data-catalog={e.key} className="flex items-center gap-3.5 rounded-xl p-3">
            <LogoTile k={e.key} />
            <div className="min-w-0 flex-1">
              <div className="text-md font-strong">{e.name}</div>
              <div className="text-sm text-pretty text-muted-foreground">{e.line}</div>
              {e.seesAsOne && who === 'everyone' && <div className="mt-0.5 text-sm text-pretty text-warning-text">{SEES_AS_ONE_LINE}</div>}
            </div>
            <Button variant="outline" disabled={busy} aria-label={`Connect ${e.name}`} onClick={() => onConnect(e)} className="flex-none">Connect</Button>
          </div>
        ))}
      </CardGrid>
    </section>
  )
}
