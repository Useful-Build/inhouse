// Library: every file Inhouse agent made or the team shared, in one place. Left panel for where files come from,
// filter tabs, two views (a gallery of previews, and a list), Select for Download and Delete, a viewer window, and a
// "Recently deleted" place that lists deleted files with Restore (they can't be opened: the server has no bytes to serve).
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { agent, demo } from '../agent'
import { AgentError } from '../agent'
import type { AgentErrorCode, LibraryFile, LibraryKind, LibraryPlace } from '../agent'
import type { LibraryView } from '../state/store'
import { useAgentData, useDeletedFiles, useLibraryFiles, useUi } from '../state/store'
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Button, CardGrid, EmptyState, Icon, IconButton, MenuItem, NavItem, PageHeader, Segmented, SelectionBar } from '../ui'
import { Confirm, SearchBox, TAP, TAP_ROW } from '../ui/fields'
import { Select } from '../ui/select-field'
import { ListGate } from '../ui/list-state'
import { selectAllWords, ShowMore, useReveal } from '../ui/show-more'
import { gateOf } from './list-gate'
import { listState } from '../state/derive'
import { SmallPicture, TypeBadge } from './library/Previews'
import { GalleryCard } from './library/GalleryCard'
import { listedAt } from './library/card-text'
import { FilterSheet } from './library/FilterSheet'
import { closeFile, leaveFile, pushFile, replaceFile, useOpenFileId, useWide } from './library/route'
import { OPEN, openSource } from './library/source'
import { Viewer } from './library/Viewer'
import { BATCH_MAX, pickStatus } from './library/batch'
import { downloadAll } from './library/download'
import { fmtWhen } from '../lib/format'
import { pictureOf, sizeBytes } from '../lib/file-meta'
import { display, nowOf } from '../state/display'

type Tab = 'all' | LibraryKind
const TABS: [Tab, string, string][] = [['all', 'All', 'stacks'], ['images', 'Images', 'image'], ['documents', 'Documents', 'description'], ['code', 'Code', 'code'], ['media', 'Audio and video', 'play_circle'], ['other', 'Other', 'attach_file']]
const VIEWS: [LibraryView, string, string][] = [['gallery', 'Gallery', 'grid_view'], ['list', 'List', 'view_list']]
type Sort = 'Newest' | 'Oldest' | 'Name' | 'Size'
const SORTS: Sort[] = ['Newest', 'Oldest', 'Name', 'Size']
// `gone`: the deleted files, whose date is when they were deleted.
const SORT_BY: Record<Sort, (a: LibraryFile, b: LibraryFile, gone: boolean) => number> = {
  Newest: (a, b, gone) => listedAt(b, gone).ms - listedAt(a, gone).ms,
  Oldest: (a, b, gone) => listedAt(a, gone).ms - listedAt(b, gone).ms,
  Name: (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }),
  Size: (a, b) => sizeBytes(b.size) - sizeBytes(a.size),
}
/** The key of the delete toast: a second delete replaces it, joined. */
const FILE_DELETE = 'library-delete'
/** The last delete and its Undo, so the next delete can join it while its toast is still showing. */
let lastDelete: { ids: string[]; undo: () => void } | null = null
/** The place that lists deleted files. The server purges them 30 days after the delete (the data map's trash period), or with their task when it expires first. */
const DELETED = 'deleted'
const KEPT_FOR = "Deleted files stay here up to 30 days. A task's files can go sooner if the task expires."
const plural = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
/** Loading: the widths of the placeholder cards' name lines. */
const SKELETON_WIDTHS = ['w-3/4', 'w-3/5', 'w-4/5', 'w-1/2', 'w-2/3', 'w-3/5']

export function Library() {
  const files = useLibraryFiles()
  const deletedFiles = useDeletedFiles()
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
  // The deleted files are read when the page opens (for the place's count) and again each time the place is chosen.
  const [deletedRead, setDeletedRead] = useState<'loading' | 'ready' | AgentErrorCode>('loading')
  const readDeleted = () => { agent.loadDeletedFiles().then(() => setDeletedRead('ready'), (e: unknown) => setDeletedRead(e instanceof AgentError ? e.code : 'unknown')) }
  useEffect(readDeleted, [])
  const [filters, setFilters] = useState(false)
  // The filter sheet is a phone's; leaving the phone layout closes it, so it doesn't reopen on the next shrink.
  if (!phone && filters) setFilters(false)

  // The search narrows every count: the places, the types and the list.
  const searched = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return files.filter(f => f.name.toLowerCase().includes(needle))
  }, [files, q])
  const inDeleted = place === DELETED
  const searchedDeleted = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return deletedFiles.filter(f => f.name.toLowerCase().includes(needle))
  }, [deletedFiles, q])
  const matching = useMemo(() => (inDeleted ? searchedDeleted : searched.filter(f => place === 'all' || f.place === place)), [inDeleted, searchedDeleted, searched, place])
  const shown = useMemo(() => matching.filter(f => tab === 'all' || f.kind === tab).sort((a, b) => SORT_BY[sort](a, b, inDeleted)), [matching, tab, sort, inDeleted])
  const paged = useReveal(shown, { resetKey: `${place}|${tab}|${sort}|${q}` })
  const count = (k: Tab) => (k === 'all' ? matching.length : matching.filter(f => f.kind === k).length)
  const placeOf = (id: string): LibraryPlace => {
    const p = places.find(x => x.id === id)
    if (!p) throw new Error(`Library: unknown place "${id}".`)
    return p
  }
  const title = place === 'all' ? 'All files' : inDeleted ? 'Recently deleted' : placeOf(place).name
  const open = files.find(f => f.id === openId)
  const pickedIds = shown.filter(f => picked[f.id]).map(f => f.id)
  // Delete, and Restore in the deleted place (the same rule on the server), show only when every picked file may be changed (`canDelete` absent means yes).
  // A request names 1 to 100 files: past that the bar's Delete and Restore wait for a smaller pick.
  const overBatch = pickedIds.length > BATCH_MAX
  const mayChange = shown.every(f => !picked[f.id] || f.canDelete !== false)
  // The viewer steps through what the page shows: this tab, place and search, in this order.
  const at = open ? shown.indexOf(open) : -1
  const prevId = at > 0 ? shown[at - 1].id : null
  const nextId = at >= 0 && at < shown.length - 1 ? shown[at + 1].id : null
  // The list kept from an earlier visit may be older than the file a link names: nothing is called missing before the read
  // this visit started is in.
  const [fresh, setFresh] = useState(false)
  useEffect(() => { void agent.libraryVisit().then(() => setFresh(true)) }, [])
  // A link to a file that doesn't exist (typed, or deleted since) falls back to the list and says so. A scenario with no
  // files at all (First day) just closes the viewer: the file was never there to lose. A list still being read, or one that
  // couldn't be, says nothing about the file: the link stays, and Retry opens it.
  const libraryRead = listState(data, 'library') === 'ready'
  useEffect(() => {
    if (!openId || open || !libraryRead || !fresh) return
    closeFile()
    if (files.length === 0) return
    useUi.getState().showToast("That file isn't available. It may have been deleted.", { icon: 'info', key: 'route-notice' })
  }, [openId, open, libraryRead, fresh, files.length])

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
  const pickPlace = (id: string) => { setPlace(id); setPicked({}); if (id === DELETED) readDeleted() }
  const search = (v: string) => { setQ(v); setPicked({}) }
  const click = (f: LibraryFile) => {
    if (!selecting) { pushFile(f.id); return }
    setPicked(p => { const n = { ...p }; if (n[f.id]) delete n[f.id]; else n[f.id] = true; return n })
  }
  // A deleted file can't be opened (the server has no bytes to serve it), so outside Select its card or row is a plain block.
  const onClickOf = (f: LibraryFile) => (inDeleted && !selecting ? undefined : () => click(f))
  // Each file from its own download URL (an attachment, so the page stays); the demo has none.
  const download = (ids: string[]) => {
    const urls = ids.map(id => agent.fileDownloadUrl(id))
    if (urls.some(u => u === null)) { showToast("Download isn't connected in this demo.", { icon: 'info' }); return }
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
    if (kept) showToast(`Uploaded ${plural(kept)}`, { icon: 'upload_file' })
  }
  const remove = (gone: string[]) => {
    // A second delete while the first toast is still up joins it, so one Undo brings back both.
    const prev = lastDelete
    const earlier = prev && useUi.getState().toasts.some(t => t.key === FILE_DELETE && t.undo === prev.undo) ? prev.ids : []
    const ids = [...earlier, ...gone]
    // A refused Undo has the agent's own notice, as a refused delete does.
    const undo = () => { agent.restoreFiles(ids).catch((e: unknown) => console.warn('Inhouse: the change was not saved.', e)); clearToast() }
    lastDelete = { ids, undo }
    // U-17: "Deleted" once the delete is taken; a refusal has the agent's own notice instead.
    agent.deleteFiles(gone).then(() => showToast(`Deleted ${plural(ids.length)}`, { icon: 'delete', undo, key: FILE_DELETE }), (e: unknown) => console.warn('Inhouse: the change was not saved.', e))
  }
  // The client tells a refusal itself; the files come back into their own place at once.
  // Resolves whether it was taken, so a refused Restore leaves the pick as it was.
  const restore = (ids: string[]): Promise<boolean> =>
    agent.restoreFiles(ids).then(() => { showToast(`Restored ${plural(ids.length)}`, { icon: 'check_circle' }); return true }, (e: unknown) => { console.warn('Inhouse: the change was not saved.', e); return false })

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
      // The next file's own control: its Restore button in the deleted place (its row is no button there), else its row or card.
      const el = to ? document.querySelector<HTMLElement>(`[${inDeleted ? 'data-restore-id' : 'data-file-id'}="${CSS.escape(to)}"]`) : null
      const box = document.querySelector<HTMLElement>('main input[aria-label="Search library"]')
      ;(el ?? list.current ?? box ?? document.querySelector<HTMLElement>('main'))?.focus()
    }, 0)
  })
  const leaveList = (f: LibraryFile, then: (ids: string[]) => unknown) => {
    // In the deleted place only a file with a Restore button can take the focus.
    const near = inDeleted ? shown.filter(x => x === f || x.canDelete !== false) : shown
    const i = near.indexOf(f)
    focusAfter.current = (near[i + 1] ?? near[i - 1])?.id ?? ''
    then([f.id])
  }
  const removeOne = (f: LibraryFile) => leaveList(f, remove)
  const restoreOne = (f: LibraryFile) => leaveList(f, restore)

  // Each file's menu. None in Select mode, where a click picks.
  const menuFor = (f: LibraryFile) => selecting ? null : inDeleted ? (
    f.canDelete === false ? null : (
      <Button variant="outline" size="sm" aria-label={`Restore ${f.name}`} data-restore-id={f.id} className={cn('bg-card shadow-xs', RESTORE_W)} onClick={() => restoreOne(f)}>Restore</Button>
    )
  ) : (
    <FileMenu file={f} phone={phone} onOpen={() => pushFile(f.id)} onDownload={() => download([f.id])}
      onSource={f.link ? () => openSource(f) : undefined} onDelete={f.canDelete === false ? undefined : () => removeOne(f)} />
  )

  const panelItem = (id: string, name: string, icon: string, n: number | undefined) => {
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
  // The Library's own list (U-03): its skeleton while read, its error, its empty words only once read.
  const gate = gateOf(data, 'library')
  const loading = gate.state === 'loading'
  // No files at all (first day): the controls have nothing to act on, so they aren't shown.
  const pool = inDeleted ? deletedFiles : files
  const empty = !loading && pool.length === 0
  // A type the Library holds none of takes room in the row for nothing. Judged on all of it, not the search or place, so
  // the row doesn't shift while those change; the picked type stays. Before the files are read, no type is claimed.
  const heldTabs = TABS.filter(([k]) => k === 'all' || k === tab || pool.some(f => f.kind === k))
  // The deleted files' count came from the same server that just failed, so Retry reads them again too.
  const retry = () => { gate.onRetry(); if (deletedRead !== 'ready') { setDeletedRead('loading'); readDeleted() } }
  // A phone shows one list, whatever view was picked on a desktop.
  const shownView = phone ? 'list' : view
  const mayUpload = demo === null
  // Nothing is added to the deleted place.
  const mayAdd = mayUpload && !inDeleted
  // The input sits outside the header, which swaps its actions when the files arrive: a file picked then isn't lost with a remounted input.
  const uploadInputEl = mayUpload ? (
    <input ref={uploadInput} type="file" multiple hidden aria-label="Files to upload" onChange={e => { void upload([...(e.target.files ?? [])]); e.target.value = '' }} />
  ) : null
  const uploadButton = mayAdd ? (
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
            {panelItem(DELETED, 'Recently deleted', 'delete', deletedRead === 'ready' ? searchedDeleted.length : undefined)}
          </nav>
        </EdgeFade>
      </aside>

      <section ref={filesArea} aria-label={title} className={phone ? 'min-w-0 flex-1' : 'flex min-h-0 min-w-0 flex-1 flex-col'}>
        {uploadInputEl}
        <PageHeader title={title} truncate={place !== 'all'} description={inDeleted ? KEPT_FOR : undefined} actions={phone || empty ? (uploadButton ?? undefined) : <>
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
          <Segmented label="File type" value={tab} onChange={pickTab} className="mt-3.5 min-h-9 w-fit max-w-full flex-none flex-wrap self-start *:min-h-7.5"
            options={heldTabs.map(([k, t]) => [k, <>{t}{!loading && <> <span className="font-book text-muted-foreground tabular-nums">{count(k)}</span></>}</>] as [Tab, ReactNode])} />
        )}

        <div ref={paged.box} data-files-scroll className={phone ? undefined : '-mx-1 mt-3 min-h-0 flex-1 overflow-y-auto px-1 pb-24'}>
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
              // The gallery's tiles, names and lines, so nothing moves when the files arrive.
              <CardGrid size="sm" className={cn('p-1', GALLERY_GAPS)}>
                {SKELETON_WIDTHS.map((w, i) => (
                  <div key={i} className="flex flex-col">
                    <Skeleton className="aspect-16/11 animate-none rounded-2xl" />
                    <div className="mx-0.5 mt-2.5 flex h-4.5 items-center"><Skeleton className={`h-3.5 animate-none rounded-sm bg-fill-hover ${w}`} /></div>
                    <div className="mx-0.5 mt-0.5 flex h-4 items-center"><Skeleton className="h-2.5 w-1/2 animate-none rounded-sm" /></div>
                  </div>
                ))}
              </CardGrid>
            )}
          </div>
        ) : gate.state !== 'ready' ? (
          <ListGate {...gate} onRetry={retry} what="the Library" />
        ) : inDeleted && deletedRead !== 'ready' ? (
          <ListGate state={deletedRead === 'loading' ? 'loading' : 'error'} error={deletedRead === 'loading' ? undefined : deletedRead} what="deleted files"
            onRetry={() => { setDeletedRead('loading'); readDeleted() }} />
        ) : pool.length === 0 ? (
          <EmptyState className="mt-4">
            <span className="block text-md font-strong text-foreground">{inDeleted ? 'Nothing deleted' : 'No files yet'}</span>
            <span className="mt-1 block text-pretty">{inDeleted ? 'Files deleted from the library show up here, so you can restore them.' : 'The files your Inhouse agent makes and your team shares will show up here.'}</span>
          </EmptyState>
        ) : shown.length === 0 ? (
          <div className="my-10 flex flex-col items-center gap-3">
            <EmptyState variant="inline" className="my-0">
              {q.trim() ? `No files match "${q.trim()}".` : tab !== 'all' ? `No files under ${TABS.find(t => t[0] === tab)![1]} here yet.` : 'No files here yet.'}
            </EmptyState>
            {(q.trim() || tab !== 'all') && <Button variant="outline" className={cn(phone && TAP_ROW)} onClick={() => { search(''); pickTab('all') }}>Clear</Button>}
          </div>
        ) : (<>{shownView === 'list' ? (
          <div ref={list} tabIndex={-1} role="list" aria-label="Files" className="@container mt-4 rounded-2xl border border-border bg-card px-2 py-1">
            {/* The columns need room: in a narrow list (the container, not the window) each row is a name over its details. */}
            <div className="hidden items-center gap-1 border-b border-divider @2xl:flex">
              <div className={`mono-label grid flex-1 ${LIST_COLS} gap-3.5 px-3 py-2.5`}>
                <span>Name</span><span>Type</span><span>Place</span><span className="text-right">Size</span><span>{inDeleted ? 'Deleted' : 'Date'}</span>
              </div>
              {/* Room for each row's menu button (or Restore). */}
              <span aria-hidden="true" className={inDeleted ? cn('h-8 flex-none', RESTORE_W) : 'size-8 flex-none'} />
            </div>
            {paged.shown.map(f => <Row key={f.id} file={f} phone={phone} selecting={selecting} gone={inDeleted} on={!!picked[f.id]} onClick={onClickOf(f)} menu={menuFor(f)} />)}
          </div>
        ) : (
          // Room around each tile for the Select and focus rings it draws outside itself.
          <CardGrid ref={list} tabIndex={-1} role="list" aria-label="Files" size="sm" className={cn('mt-4 p-1', GALLERY_GAPS)}>
            {paged.shown.map(f => <GalleryCard key={f.id} file={f} selecting={selecting} gone={inDeleted} on={!!picked[f.id]} onClick={onClickOf(f)} menu={menuFor(f)} />)}
          </CardGrid>
        )}<ShowMore of={paged} /></>)}
        </div>
      </section>

      {selecting && (
        <SelectionBar label="Selected files" status={pickStatus(pickedIds.length)} over={filesArea}>
          {!phone && <Button variant="inverse" onClick={() => setPicked(Object.fromEntries(shown.map(f => [f.id, true as const])))}>{selectAllWords(shown.length, paged.shown.length)}</Button>}
          {inDeleted ? (
            mayChange && <Button variant="inverse" disabled={!pickedIds.length || overBatch} onClick={() => { void restore(pickedIds).then(ok => { if (ok) endSelect() }) }} className={cn(phone && TAP_ROW)}><Icon name="undo" size={17} />Restore</Button>
          ) : <>
            <Button variant="inverse" disabled={!pickedIds.length} onClick={() => { download(pickedIds); endSelect() }} className={cn(phone && TAP_ROW)}><Icon name="download" size={17} />Download</Button>
            {mayChange && <Button variant={pickedIds.length ? 'destructive' : 'inverse'} disabled={!pickedIds.length || overBatch} onClick={() => setConfirm(true)} className={cn(phone && TAP_ROW)}><Icon name="delete" size={17} />Delete</Button>}
          </>}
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

/** The gallery's spacing: the rows further apart than the tiles, so each name reads with its own tile. */
const GALLERY_GAPS = 'gap-x-4.5 gap-y-6.5'
const LIST_COLS = 'grid-cols-library-list'
/** Restore's width, the same on a row and in the column header's spacer, so the columns line up. */
const RESTORE_W = 'w-20'
/** The same columns, from a list 42rem wide. */
const LIST_COLS_AT = '@2xl:grid-cols-library-list'

/** `onClick` absent: a block that can't be opened or picked (a deleted file outside Select). `gone`: a deleted file, which has no preview to draw. */
function Row({ file: f, phone, selecting, gone, on, onClick, menu }: { file: LibraryFile; phone: boolean; selecting: boolean; gone: boolean; on: boolean; onClick?: () => void; menu: ReactNode }) {
  // No previews in a phone's rows: the type badge only.
  const picture = phone || gone ? undefined : pictureOf(f)
  const Body = onClick ? 'button' : 'div'
  const thumb = picture
    ? <SmallPicture file={f} className="block size-9 flex-none rounded-lg object-cover preview-dim" />
    : <TypeBadge type={f.type} size={36} />
  return (
    <div role="listitem" className={`group flex items-center gap-1 rounded-lg transition ${on ? 'bg-fill' : 'hover:bg-accent'}`}>
    {/* The list is a container: from 42rem wide the row is columns, below it a name over its details. */}
    <Body data-file data-file-id={f.id} data-reveal tabIndex={onClick ? undefined : -1} {...(onClick ? { type: 'button' as const, onClick, 'aria-pressed': selecting ? on : undefined } : {})}
      className={`box-border flex min-h-13.5 min-w-0 flex-1 items-center gap-3.5 rounded-lg px-3 py-2 text-left text-sm @2xl:grid ${LIST_COLS_AT}`}>
      <span className="flex min-w-0 flex-1 items-center gap-3">
        {selecting && <span aria-hidden="true" className={`box-border flex size-5 flex-none items-center justify-center rounded-full text-primary-foreground ${on ? 'bg-primary' : 'border-hairline border-border-strong bg-card'}`}>{on && <Icon name="check" size={14} weight={500} />}</span>}
        {thumb}
        <span className="min-w-0">
          <span className="block text-base font-strong wrap-anywhere">{f.name}</span>
          <span className="block text-xs text-pretty text-muted-foreground wrap-anywhere @2xl:hidden">{picture && `${f.type} · `}{f.size} · {f.from}{gone && ` · Deleted ${fmtWhen(listedAt(f, gone), nowOf(), display())}`}</span>
        </span>
      </span>
      <span className="hidden font-mono text-xs text-foreground-3 @2xl:block">{f.type}</span>
      <span className="hidden min-w-0 text-foreground-3 text-pretty wrap-anywhere @2xl:block">{f.from}</span>
      <span className="hidden text-right text-foreground-3 tabular-nums @2xl:block">{f.size}</span>
      <span className="hidden text-foreground-3 tabular-nums @2xl:block">{fmtWhen(listedAt(f, gone), nowOf(), display())}</span>
    </Body>
    {menu ?? (!phone && <span aria-hidden="true" className={gone ? cn('h-8 flex-none', RESTORE_W) : 'size-8 flex-none'} />)}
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
        <IconButton icon="more_horiz" label={`Actions for ${file.name}`} tip={false} size={18}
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
