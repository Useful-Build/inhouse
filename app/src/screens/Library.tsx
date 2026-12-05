// Library: every file Inhouse agent made or the team shared, in one place. Left panel for where files come from,
// filter tabs, three views (masonry, grid, list), Select for Download and Delete, and a viewer window.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { agent, demo } from '../agent'
import type { LibraryFile, LibraryKind, LibraryPlace } from '../agent'
import type { LibraryView } from '../state/store'
import { useAgentData, useLibraryFiles, useUi } from '../state/store'
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Button, CardGrid, EmptyState, Icon, IconButton, MenuItem, NavItem, PageHeader, Segmented, SelectionBar } from '../ui'
import { Confirm, SearchBox, Select, TAP, TAP_ROW } from '../ui/fields'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'
import { listState } from '../state/derive'
import { CodeBlock, DocPage, MediaFace, TypeBadge, TypeChip } from './library/Previews'
import { FilterSheet } from './library/FilterSheet'
import { closeFile, leaveFile, pushFile, replaceFile, useOpenFileId, useWide } from './library/route'
import { OPEN, openSource } from './library/source'
import { Viewer } from './library/Viewer'
import { downloadAll } from './library/download'
import { fmtWhen } from '../lib/format'
import { display, nowOf } from '../state/display'
import { canNow } from '../state/can'

type Tab = 'all' | LibraryKind
const TABS: [Tab, string, string][] = [['all', 'All', 'stacks'], ['images', 'Images', 'image'], ['documents', 'Documents', 'description'], ['code', 'Code', 'code'], ['media', 'Audio and video', 'play_circle'], ['other', 'Other', 'attach_file']]
const VIEWS: [LibraryView, string, string][] = [['masonry', 'Masonry', 'view_quilt'], ['grid', 'Grid', 'grid_view'], ['list', 'List', 'view_list']]
type Sort = 'Newest' | 'Oldest' | 'Name' | 'Size'
const SORTS: Sort[] = ['Newest', 'Oldest', 'Name', 'Size']
const UNIT: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }
/** "2.4 KB" in bytes. */
const bytes = (size: string) => {
  const [n, unit] = size.split(' ')
  const b = Number(n) * (UNIT[unit] ?? NaN)
  if (!Number.isFinite(b)) throw new Error(`Library: unreadable size "${size}".`)
  return b
}
const SORT_BY: Record<Sort, (a: LibraryFile, b: LibraryFile) => number> = {
  Newest: (a, b) => b.at.ms - a.at.ms,
  Oldest: (a, b) => a.at.ms - b.at.ms,
  Name: (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }),
  Size: (a, b) => bytes(b.size) - bytes(a.size),
}
/** The key of the delete toast: a second delete replaces it, joined. */
const FILE_DELETE = 'library-delete'
/** The last delete and its Undo, so the next delete can join it while its toast is still showing. */
let lastDelete: { ids: string[]; undo: () => void } | null = null
const plural = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
/** Loading: the widths of the placeholder cards' name lines. */
const SKELETON_WIDTHS = ['w-3/4', 'w-3/5', 'w-4/5', 'w-1/2', 'w-2/3', 'w-3/5']

export function Library() {
  const files = useLibraryFiles()
  const data = useAgentData()
  const places = data.library.places
  const phone = useUi(s => s.phone)
  // Below 1024px the places become chips above the files, before the files column gets squeezed.
  const wide = useWide()
  const chips = phone || !wide
  const { showToast, clearToast } = useUi.getState()
  const [place, setPlace] = useState('all')
  const [tab, setTab] = useState<Tab>('all')
  // Kept in the store, so the view survives a reload (decision D7).
  const view = useUi(s => s.libraryView)
  const setView = (v: LibraryView) => useUi.getState().patch({ libraryView: v })
  const [sort, setSort] = useState<Sort>('Newest')
  const [q, setQ] = useState('')
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Record<string, true>>({})
  // An open file has its own link, so Back closes it and a link opens it (see library/route.ts).
  const openId = useOpenFileId()
  const [confirm, setConfirm] = useState(false)
  const [filters, setFilters] = useState(false)
  // The filter sheet is a phone's; leaving the phone layout closes it, so it doesn't reopen on the next shrink.
  if (!phone && filters) setFilters(false)

  // The search narrows every count: the places, the types and the list.
  const searched = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return files.filter(f => f.name.toLowerCase().includes(needle))
  }, [files, q])
  const matching = useMemo(() => searched.filter(f => place === 'all' || f.place === place), [searched, place])
  const shown = useMemo(() => matching.filter(f => tab === 'all' || f.kind === tab).sort(SORT_BY[sort]), [matching, tab, sort])
  const count = (k: Tab) => (k === 'all' ? matching.length : matching.filter(f => f.kind === k).length)
  const placeOf = (id: string): LibraryPlace => {
    const p = places.find(x => x.id === id)
    if (!p) throw new Error(`Library: unknown place "${id}".`)
    return p
  }
  const title = place === 'all' ? 'All files' : placeOf(place).name
  const open = files.find(f => f.id === openId)
  const pickedIds = shown.filter(f => picked[f.id]).map(f => f.id)
  // Delete shows only when every picked file may be deleted (`canDelete` absent means yes).
  const mayDelete = shown.every(f => !picked[f.id] || f.canDelete !== false)
  // The viewer steps through what the page shows: this tab, place and search, in this order.
  const at = open ? shown.indexOf(open) : -1
  const prevId = at > 0 ? shown[at - 1].id : null
  const nextId = at >= 0 && at < shown.length - 1 ? shown[at + 1].id : null
  // A link to a file that doesn't exist (typed, or deleted since) falls back to the list and says so. A scenario with no
  // files at all (First day) just closes the viewer: the file was never there to lose.
  const libraryLoading = listState(data, 'library') === 'loading'
  useEffect(() => {
    if (!openId || open || libraryLoading) return
    closeFile()
    if (files.length === 0) return
    useUi.getState().showToast("That file isn't available. It may have been deleted.", { icon: 'info', key: 'route-notice' })
  }, [openId, open, libraryLoading, files.length])

  // Esc closes the delete question first, then the viewer, then leaves Select mode. Left and Right step the viewer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Keys typed in a field, or used on a video or audio player, stay there.
      const inControl = e.target instanceof Element && !!e.target.closest('input, textarea, select, video, audio, [contenteditable]:not([contenteditable="false"])')
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && openId && !confirm && !inControl && !e.altKey && !e.metaKey && !e.ctrlKey) {
        const to = e.key === 'ArrowLeft' ? prevId : nextId
        if (to) { e.preventDefault(); replaceFile(to) }
        return
      }
      if (e.key !== 'Escape') return
      // The delete question listens for its own Escape (Confirm), and so does the filter sheet.
      if (confirm || filters) return
      if (openId) closeFile()
      else if (selecting) { setSelecting(false); setPicked({}) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirm, filters, openId, selecting, prevId, nextId])

  const endSelect = () => { setSelecting(false); setPicked({}) }
  // A pick only makes sense for what is on screen, so changing the tab, place or search clears it.
  const pickTab = (k: Tab) => { setTab(k); setPicked({}) }
  const pickPlace = (id: string) => { setPlace(id); setPicked({}) }
  const search = (v: string) => { setQ(v); setPicked({}) }
  const click = (f: LibraryFile) => {
    if (!selecting) { pushFile(f.id); return }
    setPicked(p => { const n = { ...p }; if (n[f.id]) delete n[f.id]; else n[f.id] = true; return n })
  }
  // Each file from its own download URL (an attachment, so the page stays); the demo has none.
  const download = (ids: string[]) => {
    const urls = ids.map(id => agent.fileDownloadUrl(id))
    if (urls.some(u => u === null)) { showToast("Download isn't connected in this demo.", { icon: 'info', ms: 4000 }); return }
    downloadAll(urls as string[])
  }
  // OC 5: the team's way into "Uploaded by the team". The demo keeps nothing, so it shows no Upload button.
  const uploadInput = useRef<HTMLInputElement>(null)
  const upload = async (picked: File[]) => {
    // One file at a time, so the files kept before a refusal are counted too. A refusal is told by the client's own
    // notice (which file, and why) and stops the rest.
    let kept = 0
    for (const file of picked) {
      try { await agent.uploadFiles([file]); kept++ } catch { break }
    }
    if (kept) showToast(`Uploaded ${plural(kept)}`, { icon: 'upload_file', ms: 4000 })
  }
  const remove = (gone: string[]) => {
    // A second delete while the first toast is still up joins it, so one Undo brings back both.
    const prev = lastDelete
    const earlier = prev && useUi.getState().toasts.some(t => t.key === FILE_DELETE && t.undo === prev.undo) ? prev.ids : []
    const ids = [...earlier, ...gone]
    const undo = () => { agent.restoreFiles(ids); clearToast() }
    lastDelete = { ids, undo }
    // U-17: "Deleted" once the delete is taken; a refusal has the agent's own notice instead.
    agent.deleteFiles(gone).then(() => showToast(`Deleted ${plural(ids.length)}`, { icon: 'delete', undo, key: FILE_DELETE }), (e: unknown) => console.warn('Inhouse: the change was not saved.', e))
  }

  // After a delete from a file's menu, focus goes to the next file, else the one before, else the list, else the
  // search box (the list is gone when the last file or search match was deleted), else the page.
  const focusAfter = useRef<string | null>(null)
  const list = useRef<HTMLDivElement | null>(null)
  // The files column: the selection bar centres on it.
  const filesArea = useRef<HTMLElement>(null)
  // Runs after every render, so a pending target is used (or dropped) by the first render after the delete.
  useEffect(() => {
    const to = focusAfter.current
    if (to === null) return
    focusAfter.current = null
    // After the menu's own close, which would give focus back to its (now gone) button.
    setTimeout(() => {
      const el = to ? document.querySelector<HTMLElement>(`[data-file-id="${CSS.escape(to)}"]`) : null
      const box = document.querySelector<HTMLElement>('main input[aria-label="Search library"]')
      ;(el ?? list.current ?? box ?? document.querySelector<HTMLElement>('main'))?.focus()
    }, 0)
  })
  const removeOne = (f: LibraryFile) => {
    const i = shown.indexOf(f)
    focusAfter.current = (shown[i + 1] ?? shown[i - 1])?.id ?? ''
    remove([f.id])
  }

  // Each file's menu. None in Select mode, where a click picks.
  const menuFor = (f: LibraryFile) => selecting ? null : (
    <FileMenu file={f} phone={phone} onOpen={() => pushFile(f.id)} onDownload={() => download([f.id])}
      onSource={f.link ? () => openSource(f) : undefined} onDelete={f.canDelete === false ? undefined : () => removeOne(f)} />
  )

  const panelItem = (id: string, name: string, icon: string, n: number) => {
    const active = place === id
    return chips ? (
      // A place filters the files, so it's pressed, not the current page. The same selected look as the side menus.
      <NavItem key={id} size="chip" icon={icon} label={name} meta={loading ? undefined : n} active={active} aria-pressed={active} aria-current={undefined}
        className={cn('text-sm', phone && TAP_ROW)} onClick={() => pickPlace(id)} />
    ) : (
      <NavItem key={id} icon={icon} label={name} meta={loading ? undefined : n} active={active} aria-pressed={active} aria-current={undefined} onClick={() => pickPlace(id)} />
    )
  }

  const filterCount = Number(sort !== 'Newest') + Number(tab !== 'all')
  // The Library's own list (U-03): its skeleton while read, its error or not-read line, its empty words only once read.
  const gate = gateOf(data, 'library')
  const loading = gate.state === 'loading'
  // No files at all (first day): the controls have nothing to act on, so they aren't shown.
  const empty = !loading && files.length === 0
  // A phone shows one list, whatever view was picked on a desktop.
  const shownView = phone ? 'list' : view
  // Upload is a brand person's (U-12, row 63): the Inhouse team's Library has none.
  const mayUpload = demo === null && canNow('upload')
  // The input sits outside the header, which swaps its actions when the files arrive: a file picked then isn't lost with a remounted input.
  const uploadInputEl = mayUpload ? (
    <input ref={uploadInput} type="file" multiple hidden aria-label="Files to upload" onChange={e => { void upload([...(e.target.files ?? [])]); e.target.value = '' }} />
  ) : null
  const uploadButton = mayUpload ? (
    <Button variant="outline" size="lg" className={cn(phone && TAP_ROW)} onClick={() => uploadInput.current?.click()}><Icon name="upload_file" size={17} />Upload</Button>
  ) : null
  const selectButton = (
    <Button variant="outline" size="lg" aria-pressed={selecting} className={cn(phone && TAP_ROW)} onClick={() => (selecting ? endSelect() : setSelecting(true))}>
      {selecting ? 'Done' : 'Select'}
    </Button>
  )

  return (
    // Desktop: the places panel and the title row stay put, and only the files scroll (App gives this page the height under the top bar). Phone: the page scrolls.
    <div className={phone ? 'flex flex-col gap-3 px-(--app-pad-x) pt-2 pb-24' : cn('box-border flex min-h-0 grow basis-0 px-(--app-pad-x) pt-2', chips ? 'flex-col gap-3' : 'items-stretch gap-7')}>
      <aside aria-label="Places" className={chips ? 'flex min-w-0 flex-none flex-col gap-2.5' : 'flex w-library-nav flex-none flex-col gap-3.5 overflow-y-auto pb-6'}>
        <SearchBox value={q} onChange={search} placeholder="Search library" label="Search library" className="flex-none" />
        <EdgeFade on={phone} className={phone ? '-mx-(--app-pad-x) -my-1.5' : undefined}>
          <nav aria-label="Library places" className={phone ? 'flex gap-2 overflow-x-auto px-(--app-pad-x) py-1.5' : chips ? 'flex flex-wrap gap-2' : 'flex flex-col gap-px'}>
            {panelItem('all', 'All files', 'stacks', searched.length)}
            {places.map(p => panelItem(p.id, p.name, p.icon, searched.filter(f => f.place === p.id).length))}
          </nav>
        </EdgeFade>
      </aside>

      <section ref={filesArea} aria-label={title} className={phone ? 'min-w-0 flex-1' : 'flex min-h-0 min-w-0 flex-1 flex-col'}>
        {uploadInputEl}
        <PageHeader title={title} truncate actions={phone || empty ? (uploadButton ?? undefined) : <>
          <Select label="Sort" value={sort} options={SORTS} onChange={v => setSort(v as Sort)} minWidth={120} />
          <Segmented label="View" value={view} options={VIEWS} onChange={setView} />
          {selectButton}
          {uploadButton}
        </>} />
        {phone && !empty && (
          // Its own row in both modes, so Select and Done swap in place and the list doesn't move.
          <div className="mt-3.5 flex items-center gap-2.5">
            <Button variant="outline" size="lg" className={TAP_ROW} onClick={() => setFilters(true)}>
              <Icon name="tune" size={18} />Filters{filterCount > 0 && <span className="font-book text-muted-foreground tabular-nums">{filterCount}</span>}
            </Button>
            {selectButton}
          </div>
        )}
        {!phone && !empty && (
          // On desktop the tab bar is a nav row's 36px, level with the selected place beside it.
          <Segmented label="File type" value={tab} onChange={pickTab} className="mt-3.5 h-9 w-fit max-w-full self-start"
            options={TABS.map(([k, t]) => [k, <>{t}{!loading && <> <span className="font-book text-muted-foreground tabular-nums">{count(k)}</span></>}</>] as [Tab, ReactNode])} />
        )}

        <div className={phone ? undefined : '-mx-1 mt-3 min-h-0 flex-1 overflow-y-auto px-1 pb-24'}>
        {loading ? (
          <div role="status" aria-busy="true" className="mt-4">
            <span className="sr-only">Loading files</span>
            {phone ? (
              // The same rows as the loaded list: a badge, a name and a details line, so nothing moves when the files arrive.
              <div className="rounded-2xl border border-border bg-card px-2 py-1">
                {SKELETON_WIDTHS.map((w, i) => (
                  <div key={i} className="box-border flex min-h-13.5 items-center gap-3.5 px-3 py-2">
                    <Skeleton className="size-9 flex-none animate-none rounded-lg" />
                    <div className="min-w-0 flex-1">
                      <div className="flex h-6 items-center"><Skeleton className={`h-3.5 animate-none rounded-sm bg-fill-hover ${w}`} /></div>
                      <div className="flex h-4 items-center"><Skeleton className="h-2.5 w-1/2 animate-none rounded-sm" /></div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <CardGrid size="sm">
                {SKELETON_WIDTHS.map((w, i) => (
                  <div key={i} className="box-border flex flex-col overflow-hidden rounded-xl border border-border bg-card">
                    <Skeleton className="aspect-4/3 animate-none rounded-none" />
                    <div className="flex flex-col gap-2 px-3 pt-2.5 pb-3">
                      <Skeleton className={`h-3.5 animate-none rounded-sm bg-fill-hover ${w}`} />
                      <Skeleton className="h-2.5 w-1/2 animate-none rounded-sm" />
                    </div>
                  </div>
                ))}
              </CardGrid>
            )}
          </div>
        ) : gate.state !== 'ready' ? (
          <ListGate {...gate} what="the Library" />
        ) : files.length === 0 ? (
          <EmptyState className="mt-4">
            <span className="block text-md font-strong text-foreground">No files yet</span>
            <span className="mt-1 block text-pretty">The files your Inhouse agent makes and your team shares will show up here.</span>
          </EmptyState>
        ) : shown.length === 0 ? (
          <div className="my-10 flex flex-col items-center gap-3">
            <EmptyState variant="inline" className="my-0">
              {q.trim() ? `No files match "${q.trim()}".` : tab !== 'all' ? `No files under ${TABS.find(t => t[0] === tab)![1]} here yet.` : 'No files here yet.'}
            </EmptyState>
            {(q.trim() || tab !== 'all') && <Button variant="outline" className={cn(phone && TAP_ROW)} onClick={() => { search(''); pickTab('all') }}>Clear</Button>}
          </div>
        ) : shownView === 'list' ? (
          <div ref={list} tabIndex={-1} role="list" aria-label="Files" className="@container mt-4 rounded-2xl border border-border bg-card px-2 py-1">
            {/* The columns need room: in a narrow list (the container, not the window) each row is a name over its details. */}
            <div className="hidden items-center gap-1 border-b border-divider @2xl:flex">
              <div className={`mono-label grid flex-1 ${LIST_COLS} gap-3.5 px-3 py-2.5`}>
                <span>Name</span><span>Type</span><span>Place</span><span className="text-right">Size</span><span>Date</span>
              </div>
              {/* Room for each row's menu button. */}
              <span aria-hidden="true" className="size-8 flex-none" />
            </div>
            {shown.map(f => <Row key={f.id} file={f} phone={phone} selecting={selecting} on={!!picked[f.id]} onClick={() => click(f)} menu={menuFor(f)} />)}
          </div>
        ) : shownView === 'grid' ? (
          <CardGrid ref={list} tabIndex={-1} role="list" aria-label="Files" size="sm" className="mt-4">
            {shown.map(f => <Card key={f.id} file={f} grid selecting={selecting} on={!!picked[f.id]} onClick={() => click(f)} menu={menuFor(f)} />)}
          </CardGrid>
        ) : (
          <div ref={list} tabIndex={-1} role="list" aria-label="Files" className="mt-4 columns-library gap-3.5">
            {shown.map(f => <Card key={f.id} file={f} grid={false} selecting={selecting} on={!!picked[f.id]} onClick={() => click(f)} menu={menuFor(f)} />)}
          </div>
        )}
        </div>
      </section>

      {selecting && (
        <SelectionBar label="Selected files" status={pickedIds.length ? `${pickedIds.length} selected` : 'Select files'} over={filesArea}>
          {!phone && <Button variant="inverse" onClick={() => setPicked(Object.fromEntries(shown.map(f => [f.id, true as const])))}>Select all</Button>}
          <Button variant="inverse" disabled={!pickedIds.length} onClick={() => { download(pickedIds); endSelect() }} className={cn(phone && TAP_ROW)}><Icon name="download" size={17} />Download</Button>
          {mayDelete && <Button variant={pickedIds.length ? 'destructive' : 'inverse'} disabled={!pickedIds.length} onClick={() => setConfirm(true)} className={cn(phone && TAP_ROW)}><Icon name="delete" size={17} />Delete</Button>}
        </SelectionBar>
      )}

      {open && <Viewer file={open} place={placeOf(open.place)} onClose={closeFile} onLeave={leaveFile} onDownload={() => download([open.id])}
        onPrev={prevId ? () => replaceFile(prevId) : undefined} onNext={nextId ? () => replaceFile(nextId) : undefined} />}
      {phone && filters && (
        <FilterSheet sort={sort} sorts={SORTS} onSort={setSort} tab={tab} tabs={TABS.map(([k, t, icon]) => [k, t, count(k), icon])} onTab={pickTab} onClose={() => setFilters(false)} />
      )}
      {confirm && (
        <Confirm label="Delete files" title={`Delete ${plural(pickedIds.length)}?`} action="Delete" onCancel={() => setConfirm(false)}
          onConfirm={() => { remove(pickedIds); setConfirm(false); endSelect() }}>
          They leave the library for everyone on the team. You can undo it right after.
        </Confirm>
      )}
    </div>
  )
}

const LIST_COLS = 'grid-cols-library-list'
/** The same columns, from a list 42rem wide. */
const LIST_COLS_AT = '@2xl:grid-cols-library-list'

function Check({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={`absolute top-2 right-2 box-border flex size-6 items-center justify-center rounded-full text-primary-foreground shadow-xs ${on ? 'border-2 border-card bg-primary' : 'border-hairline border-border-strong bg-card/90'}`}>
      {on && <Icon name="check" size={15} weight={500} />}
    </span>
  )
}

function Card({ file: f, grid, selecting, on, onClick, menu }: { file: LibraryFile; grid: boolean; selecting: boolean; on: boolean; onClick: () => void; menu: ReactNode }) {
  const place = useAgentData().library.places.find(p => p.id === f.place)
  const phone = useUi(s => s.phone)
  // A picture, page or poster steps down in dark (preview-dim); code and badges follow the theme already.
  const frame = (child: React.ReactNode, bg = 'bg-muted', dim = true) => (
    <div className={`relative overflow-hidden ${bg} ${dim ? 'preview-dim' : ''} ${grid ? 'aspect-4/3' : ''}`}>{child}</div>
  )
  // The picture part of the card. Plain files (no preview of their own) get a badge instead.
  let visual: React.ReactNode = null
  if (f.src) visual = frame(<img src={f.src} alt="" loading="lazy" className={`block w-full ${grid ? 'h-full' : ''} ${grid && f.ratio === '8/5' ? 'object-contain' : 'object-cover'}`} style={{ aspectRatio: grid ? undefined : f.ratio }} />)
  else if (f.doc) visual = frame(<DocPage doc={f.doc} />, 'bg-card')
  else if (f.media) visual = frame(<MediaFace file={f} ratio={grid ? '4 / 3' : '16 / 9'} />)
  else if (grid) {
    visual = frame(f.text
      ? <CodeBlock text={f.text} lines={9} className="box-border h-full rounded-none" />
      : <div className="absolute inset-0 flex items-center justify-center"><TypeBadge type={f.type} size={64} /></div>, 'bg-muted', false)
  }
  const head = !visual && (
    // On a phone the badge sits above the name, so the name gets the full card width for its two lines.
    <div className={`flex pt-3.5 pl-3.5 ${selecting ? 'pr-11' : 'pr-3.5'} ${phone ? 'flex-col items-start gap-2' : 'flex-row items-center gap-3'}`}>
      <TypeBadge type={f.type} size={40} />
      <span className="min-w-0 max-w-full flex-1 text-sm leading-card font-strong wrap-anywhere">{f.name}</span>
    </div>
  )
  return (
    // The card is the list item; the button inside opens (or, in Select mode, picks) the file, and the menu sits beside it.
    // The card draws the button's focus ring, since its rounded clip would cut the button's own.
    <div role="listitem"
      className={`group relative box-border w-full break-inside-avoid overflow-hidden rounded-xl border border-border bg-card transition has-[[data-file]:focus-visible]:outline-2 has-[[data-file]:focus-visible]:outline-offset-2 has-[[data-file]:focus-visible]:outline-ring ${grid ? 'm-0' : 'mx-0 mt-0 mb-3.5'} ${on ? 'shadow-selected' : 'shadow-card hover:-translate-y-px hover:shadow-float'}`}>
    <button type="button" data-file data-file-id={f.id} aria-pressed={selecting ? on : undefined} onClick={onClick} className="block h-full w-full text-left focus-visible:outline-none">
      {visual}
      {head}
      {!visual && f.text && !grid && <div className="px-3.5 pt-3"><CodeBlock text={f.text} lines={6} /></div>}
      <div className={cn(visual ? 'px-3 pt-2.5 pb-3' : 'px-3.5 pt-2 pb-3.25')}>
        {visual && (
          <div className="flex items-center gap-2">
            <span className={`min-w-0 flex-1 text-sm leading-card font-strong wrap-anywhere ${grid ? 'min-h-card-name' : ''}`}>{f.name}</span>
            {!f.src && <TypeChip type={f.type} />}
          </div>
        )}
        {/* Two lines, so a chat's name isn't cut. A grid tile keeps both lines' room, so its tiles stay even. */}
        <div className={`flex items-start gap-1.25 text-xs text-muted-foreground ${visual ? 'mt-0.5' : ''} ${grid ? 'min-h-card-meta' : ''}`}>
          {place && <span className="mt-px flex flex-none"><Icon name={place.icon} size={13} /></span>}<span className="min-w-0 text-pretty">{f.from}{/* Room for the menu on the last line only, so the lines above use the full width. */}{menu && <span aria-hidden="true" className="inline-block w-8" />}</span>
        </div>
      </div>
      {selecting && <Check on={on} />}
    </button>
    {menu && <div className="absolute right-2 bottom-2">{menu}</div>}
    </div>
  )
}

function Row({ file: f, phone, selecting, on, onClick, menu }: { file: LibraryFile; phone: boolean; selecting: boolean; on: boolean; onClick: () => void; menu: ReactNode }) {
  // No previews in a phone's rows: the type badge only.
  const picture = !!f.src && !phone
  const thumb = picture
    ? <img src={f.src} alt="" loading="lazy" className="block size-9 flex-none rounded-lg object-cover preview-dim" />
    : <TypeBadge type={f.type} size={36} />
  return (
    <div role="listitem" className={`group flex items-center gap-1 rounded-lg transition ${on ? 'bg-fill' : 'hover:bg-accent'}`}>
    {/* The list is a container: from 42rem wide the row is columns, below it a name over its details. */}
    <button type="button" data-file data-file-id={f.id} aria-pressed={selecting ? on : undefined} onClick={onClick}
      className={`box-border flex min-h-13.5 min-w-0 flex-1 items-center gap-3.5 rounded-lg px-3 py-2 text-left text-sm @2xl:grid ${LIST_COLS_AT}`}>
      <span className="flex min-w-0 flex-1 items-center gap-3">
        {selecting && <span aria-hidden="true" className={`box-border flex size-5 flex-none items-center justify-center rounded-full text-primary-foreground ${on ? 'bg-primary' : 'border-hairline border-border-strong bg-card'}`}>{on && <Icon name="check" size={14} weight={500} />}</span>}
        {thumb}
        <span className="min-w-0">
          <span className="block text-base font-strong wrap-anywhere">{f.name}</span>
          <span className="block text-xs text-pretty text-muted-foreground wrap-anywhere @2xl:hidden">{picture && `${f.type} · `}{f.size} · {f.from}</span>
        </span>
      </span>
      <span className="hidden font-mono text-xs text-foreground-3 @2xl:block">{f.type}</span>
      <span className="hidden min-w-0 text-foreground-3 text-pretty wrap-anywhere @2xl:block">{f.from}</span>
      <span className="hidden text-right text-foreground-3 tabular-nums @2xl:block">{f.size}</span>
      <span className="hidden text-foreground-3 tabular-nums @2xl:block">{fmtWhen(f.at, nowOf(), display())}</span>
    </button>
    {menu ?? (!phone && <span aria-hidden="true" className="size-8 flex-none" />)}
    </div>
  )
}

/** A file's "···" menu: Open, Download, where it came from and Delete. Shown on hover and focus, always on a phone. */
/** No `onDelete` (the file's `canDelete` is false): no Delete item. */
function FileMenu({ file, phone, onOpen, onDownload, onSource, onDelete }: {
  file: LibraryFile; phone: boolean; onOpen: () => void; onDownload: () => void; onSource?: () => void; onDelete?: () => void
}) {
  const items: [string, string, () => void][] = [
    ['open_in_full', 'Open', onOpen],
    ['download', 'Download', onDownload],
    ...(onSource && file.link ? [[file.link.to === 'chat' ? 'chat_bubble' : file.link.to === 'routines' ? 'event_repeat' : 'task_alt', OPEN[file.link.to], onSource] as [string, string, () => void]] : []),
  ]
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton icon="more_horiz" label={`Actions for ${file.name}`} size={18}
          className={cn('bg-card shadow-xs hover:bg-accent data-[state=open]:opacity-100', phone ? TAP : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100')} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={16} aria-label="File actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input">
        {items.map(([icon, t, go]) => (
          <MenuItem key={t} onSelect={go}>
            <Icon name={icon} size={18} />{t}
          </MenuItem>
        ))}
        {onDelete && <>
          <DropdownMenuSeparator className="mx-0 my-1" />
          <MenuItem variant="destructive" onSelect={onDelete}>
            <Icon name="delete" size={18} />Delete
          </MenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Phone: a row that scrolls sideways inside itself, with a fade at the right edge while more is hidden there. */
function EdgeFade({ on, className, children }: { on: boolean; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  useEffect(() => {
    // The scrolling element is the control inside.
    const el = box.current?.firstElementChild
    if (!on || !(el instanceof HTMLElement)) { setMore(false); return }
    const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    check()
    el.addEventListener('scroll', check, { passive: true })
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => { el.removeEventListener('scroll', check); ro.disconnect() }
  }, [on])
  return (
    <div ref={box} className={cn('relative', className)}>
      {children}
      {more && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-4 bg-linear-to-l from-background" />}
    </div>
  )
}
