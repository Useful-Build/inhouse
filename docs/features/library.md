# Library

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

Library: browse and filter
  Path:     Library (`#/library`)
  Selector: type tabs (`radiogroup` "File type"); the header's buttons "Search library", "Where files came from: <place>",
            "Sort: <sort>", "Select", "Upload" (product only) and the view switch (`radiogroup` "View": Gallery, List); the
            menus "Where files came from" and "Sort" (`menuitemradio`); a phone: the place chips, Filters and Select
  Expected: on a computer the files take the page's full width under the title "Library"; the search and the filters are
            icons beside it. The folder menu lists Everywhere, each place and Recently deleted, each with its count; a pick
            turns its icon into a dark pill with the place's name and an x that shows everything again, and Sort does
            the same with its word and a check by the pick in its menu. The search opens in place from its icon or "/", and its x or
            Escape clears and closes it, with the focus back on the icon; a search typed on a phone-width window shows open once the window is wide. The icons hide only on a first day with no
            file at all, where Upload shows with its word. A phone keeps its search box, place chips and filter sheet.
            Every type has a tab, at 0 too; a chart kept as a file is under Charts alone; the search and the place change the counts. Until the files are read only
            All shows, and Retry after a failed read reads the deleted files again too. The tabs wrap when they don't
            fit one line. Tabs and places filter with matching counts; a search by name that matches nothing says "No files match" and "Nothing here
            matches “x”.", a type or place that holds nothing "Try another type or place.", each with Clear, which clears the search, the type and the
            place (Recently deleted stays); the gallery and the list show the same files; the view picked is kept across a reload, and a view saved before the gallery
            ('masonry', 'grid', or anything unreadable) opens on the gallery, a saved list stays the list.
            In the product the files are read when the page opens and again on each change while it shows; with the page
            closed no tab reads them. The first visit shows the skeleton while they're read; a later one shows the list
            it had at once and what changed when the read is in. A link to a file waits for that read before it says the
            file isn't available. A first read that fails shows Retry, and the next visit reads again. Each visit reads
            the list once, however late the page's own code arrives. The list, its counts and the agent's search leave out an answer's drafts (the pictures
            an image tool made that the agent didn't name as results, and those it made for a file: chats.md, "Chat: pictures the agent makes");
            Recently deleted shows every deleted file, drafts too
  Covered:  e2e/library.spec.ts, e2e/library-polish.spec.ts, src/screens/Library.actions.test.ts (the folder menu and its x,
            the search from / and its Clear), e2e/visual.spec.ts (the folder menu, a search with the sort menu, Recently deleted and
            1100 px, light and dark), src/state/session.upgrade.test.ts,
            src/state/session.property.test.ts, src/agent/http/library-on-demand.test.ts (the requests each event costs
            with the page open and closed, a read cut or outlived by its page), src/screens/Library.link.test.ts,
            src/App.sweep.missing.test.ts (nothing false while an answer is missing, Retry brings it all back),
            e2e/real/library-on-demand.spec.ts (the reads a real browser makes: none on Today, one each visit),
            server/files/store.test.ts (a page of the list, live or deleted, reads a page of rows whatever the Library
            holds, in order with ties by id), server/images/choose.test.ts (the list and the search gain the results and no draft)
  Gaps:     no filter shows the drafts, and the pictures made for a file that was never saved show in their chat but not here

Library: gallery cards
  Path:     Library (`#/library`), the Gallery view (the default on a desktop; a phone shows the list)
  Selector: `[role=listitem]` cards in the "Files" list; the tile `[data-tile]`; the app's own sheet
            `[data-sheet="drawn"]`, a page of its own `[data-sheet="own"]`; the file's button `[data-file]`
  Expected: three tiles to a row at 1440 and two at 1100 (`grid-cols-cards-sm`), every tile 186px tall;
            under each tile the name on one line and "Nov 16, Task: ..." (the date, then where
            it came from; a routine's file names its routine, by its name now) on one line, each cut with an ellipsis, and a cut one shows whole in a tooltip over the card;
            a coloured type tag on the tile (the chat file cards' colours, `typeTone`; plain on a photo); each format's
            preview: Markdown typeset (headings as plain words, paragraphs, list items: "Friday email", not
            "# Friday email"; the viewer draws a real file with the side panel's view, and the demo's sample as
            written), CSV a table (header and first rows, columns sized to their
            headers, numbers, dates (ISO, `12/21/2026`, `21.12.2026` or by month name) and weekday or month names, and only as many as fit with those whole; other words such
            as order ids and product names may be cut, but a column that would leave the words over 15% short of room is left out), its first four rows over
            "N rows" when the whole file was read, Excel the first sheet's first rows with "N sheets" (a formula with no
            stored value reads "Not calculated"), JSON coloured
            (keys, strings, numbers) and laid out, text and code as written, (in the product the list comes without the files' text:
            a Markdown, CSV, JSON or text card reads its file's first 16 KB from the download once it is within a screen of the view,
            six at a time, kept for the visit; until then it's a blank sheet of the same size, a card scrolled away before its
            text came gives its place up, and one that can't be read shows its type's icon and is tried again the next time
            it comes near), a chart kept as a file its title over its marks alone ("Library: charts"), a picture filling the tile (a drawing, SVG
            or chart sits whole on a white card; a PNG or JPEG of 100 KB to 20 MB draws its small copy, a 960 px WebP
            from route 172 made on its first view and kept, here and in a list row, and the original where there's no
            small copy or it can't be had; the viewer always opens the original), audio and video their poster or waveform, a PDF the app drew its
            first page, an HTML page its own miniature (the viewer's frame at 1280px wide with its script only, no downloads, tabs or forms, scaled down,
            `inert`, aria-hidden and out of the pointer's reach, loaded once the card is within a screen of the view and asked
            for its page once, with no separate status read; a frame that errors or hasn't loaded in 30 s shows the HTML
            type's icon face instead of keeping the loading look, and a page loading after that stays on the icon),
            a real PDF its first page and a deck its first slide (from route 174's PDF, only for a deck a task saved)
            with "N pages" or "N slides", drawn by PDF.js in a chunk of its own once the card is near, two files at a
            time across the page, read once per card (the list read again doesn't cut a read on its way and start it over) and kept for the visit, the drawn page handed to the card as a data:image/png picture
            (the app's img-src 'self' data: CSP shows it and nothing is left to revoke); a file that hasn't drawn in 30 s (a read that hangs, a PDF
            that never finishes) gives its place to the next card and shows its icon, and is tried again the next time
            its card shows; Word, ZIP and any other type, and a PDF, deck or workbook
            that can't be read (over 8 MB for a PDF, past the workbook caps, a password, no deck preview, the demo's
            files with no bytes), the fallback sheet with the type's icon; dark: the tile dark, every sheet the app
            draws dark with light text, a page, PDF, slide or picture its own colours a step dimmer (`preview-dim`);
            hover lifts the sheet (not with reduced motion) and shows the menu in the tile's corner; Select mode rings
            the tile and shows a check; a keyboard focus ring on the tile
  Covered:  e2e/library.spec.ts, e2e/library-polish.spec.ts, src/screens/library/card-text.test.ts, src/screens/library/csv-card.test.ts,
            server/files/small-picture.test.ts (one transform a picture, every case that draws the original, who gets a
            copy and when it goes), ops/coverage/chat-watch-connectors/small-pictures.test.ts (a copy goes with its
            original in every data job), src/screens/library/Previews.test.ts (a card falls back to the original; an HTML card asks for its page once, through its frame, a list
            read again keeps the same frame; a frame that never loads shows the HTML icon face at the deadline, one
            that loads in time keeps its miniature, and one that errors shows the icon),
            src/screens/library/RenderedFace.test.ts (the card's picture source is a data:image/png URL; a list read
            again keeps the card's one fetch),
            src/screens/library/TextCard.test.ts (which cards read their text, how many at once, a card scrolled away, a
            list read again, a failed read), server/api/library.test.ts (the list without text reads no file; a card's
            read is the text the list sent), server/files/routine-name.test.ts (a routine run's file names its routine), e2e/real/library-text-card.spec.ts (a saved note's card after a reload),
            src/screens/library/in-turn.test.ts (two at a time, a card that left gives its place up, two stalled
            previews give theirs back at the deadline), e2e/real/library-pdf-card.spec.ts (a real PDF's card shows its
            first page with no CSP violation)
  Gaps:     no spec draws a small copy made by the real Images binding (the tests use a stand-in, and the test build has no
            binding); a GIF or WebP always draws its original; a PDF's, deck's or workbook's stalled read is left running after its deadline (the queue stops waiting for it; the fetch
            isn't cancelled until the card leaves); the deck and workbook previews read real bytes, which the demo's Library doesn't keep (its PDFs and
            sheets are drawn from their `doc` and `table` data), so no spec draws a deck or workbook yet; the keyboard focus ring on a
            tile has no assertion of its own (the visual baselines show it only if a run focuses a card); Word text
            isn't extracted (the fallback sheet)

Library: viewer
  Path:     Library -> open a file
  Selector: viewer window, link back to the source
  Expected: the viewer opens, its link goes to the chat, routine or approval, arrow keys step through files, Back closes
            it; on a desktop the window is one size for every file (1000 by 640px, less in a smaller window), grows out
            of the tile or row it was opened from and slides the next file in from its side (neither with reduced
            motion), and its header has the type's chip and "N of M" in the list shown; the details rail has a hairline beside the preview, the facts Type, Size, Date and Made by
            or Uploaded by at regular weight, then a From block under its own hairline: a small muted label and, when
            the file has a link, one card (the place's icon, the source title on up to two lines, then Open the task,
            Open Routines or Open the approval with a chevron) that opens the source, or plain text with no icon when
            the file has no link; Download sits at the foot of the rail, full width, and a phone
            keeps the older details list and arrow link; a video plays in the viewer with the browser's own controls over its poster (`playsInline`,
            `preload="metadata"`), and a recording under its waveform, each from the file itself (the download route
            answers byte ranges, so it starts and seeks without the whole file; one with no bytes to play keeps its
            still face); a picture or a video has an Enlarge button ("Enlarge <name>") in the header that opens the
            media viewer over the file window (the chat's: zoom for a picture, the browser's controls for a video from
            the second it had reached, Download, Close; Escape or a click outside closes it alone, the arrow keys stay
            with it, and focus goes back to Enlarge; the media viewer sits on its own layer over the file window, a
            question over it); a real file (product build) opens in the chat side panel's own
            view from its bytes, after the app's loading look: a PDF its pages (up to 50; over 32 MB points to
            Download), a deck its PDF preview (a deck with none says so), an Excel workbook its sheets (over 8 MB
            points to Download), a CSV a table, Markdown typeset, JSON, text and code highlighted, each cut at the
            panel's own cap with its note; a deck keeps its slides here after the chat that made it
            is deleted; a type with no preview (a Word file) says "No preview for this file. Download it to open it."; if the
            sign-in has ended, opening or downloading a real file shows the signed-out screen, never the login page as the
            file, and a card whose preview can't be read asks the client, so it does too; a download that can't be had
            (gone, offline) says so and saves nothing; an HTML page that answers and then errors, or never loads in 30 s, says it couldn't load; the demo's sample files have no bytes and keep their document page, table or text as written; downloads keep a data file's own name (tsv, log,
            yaml, yml, ini, toml, ics, vcf, sql) and add .txt to anything else that could run or render (xml, js, py, sh
            ...; HTML and SVG keep their own names since S-20, see below); a file named with a # is saved with it as No.
            ("Invoice #1042.pdf" is kept as "Invoice No. 1042.pdf")
  Covered:  e2e/library.spec.ts (the players' markup, Enlarge for a picture and a video, a recording has none, a byte
            range on the demo's MP4, WebM and M4A samples), server/demo-video-range.test.ts (the demo Worker's ranges),
            src/ui/z-layers.test.ts (the stacking order, the media viewer over the file window),
            e2e/library-polish.spec.ts, e2e/page-details.spec.ts, e2e/api/library.spec.ts, e2e/api/attachments.spec.ts,
            server/files/kinds.test.ts, server/files/view.test.ts (a video row carries its address and its mark),
            server/files-io/caps.test.ts, server/files-io/range.property.test.ts, server/api/library.test.ts (a byte
            range on the download), server/files-io/preview.test.ts (a deck's preview outlives its chat),
            src/screens/library/Viewer.preview.test.ts (a real PDF, XLSX, CSV, Markdown,
            JSON and deck open in the side panel's view; a demo file keeps its doc and table; a Word file says it has no
            preview), src/agent/http/files.test.ts (a Library file behind an ended sign-in), src/agent/http/library.test.ts
            and src/screens/library/download.test.ts (a download asked about first: ended, gone, offline),
            src/screens/library/Previews.test.ts (a page that fails after a good answer),
            e2e/real/library-pdf-card.spec.ts (opening the PDF's viewer shows its drawn pages)
  Gaps:     an HTML file's gallery miniature can't tell an ended sign-in (the app can't read what its frame was answered); the demo's video and recording are an MP4 (H.264) and an M4A (AAC), which not every browser build CI
            runs can decode: CI checks the players' markup, and playback is proven on the chat's WebM sample and by
            live QA; the product keeps a video only as
            a connected tool's saved file (chats.md, "a connected tool's pictures and videos are kept") and no audio type, so its Library shows a recording only in the demo

Library: charts
  Path:     Library -> Charts; a routine's report with a chart -> Saved Files
  Selector: type tab "Charts"; a chart's tile `[data-tile] [data-chart]`; its window "File: <title>" with the chart card
            `[data-md-chart]` and the buttons "Copy the numbers" and "Save as PNG"; a report's row `[data-run-file]`
  Expected: when a team routine's run ends well, each chart its report drew is saved as a file of that run, once however
            often the end is delivered: a Markdown file "<title>.chart.md" holding the chart's own block
            (`shared/chart-file.ts`; two with one title get a number, one with none is "Chart"). None is saved from a run
            only its maker may read, from one that read a customer's details (nobody could open it), from a failed run, or of a
            block the app won't draw (one reader decides for both, `readDrawableChart` in `shared/chart-block.ts`). Files the agent
            saves itself in a run or a chat that uses a personal connection still go to the team's Library (decision 0033; the
            connect card and the routine sheet say so); only a report's charts from a private run are not saved. A chart is
            the server's copy, not something the run did: it changes nothing of the run's line, its "Saved n files" or its
            bell. It's saved once the end is, so a save that fails is logged (`report_charts_not_kept`) and the run still ends. Route 62 sends the title as the file's name and `chart: true`; its `type` and `kind` stay
            the Markdown file's, so an app that doesn't know charts lists, opens and downloads it as a note. A person's upload is
            never a chart. The tile, the list's Type column and the facts say "Chart". The tile has the chart's title and
            its marks with no axis, legend or button, and a screen reader hears the title, the kind of chart and its series.
            The window shows the card a task draws (Chart and Table, the legend, the source line as words) without the buttons in its foot:
            "Copy the numbers" copies the CSV, "Save as PNG" saves the card, and the file's menu keeps Download. A text with no
            chart in it, or one that can't be drawn, says "Couldn't draw this chart." on the tile and with the reason in
            the window, and so does one whose code won't load, without the page's error screen; a file that can't be read says "Couldn't load this chart."; either window keeps the facts and
            has Download in place of the two buttons, and so has a window whose chart is still loading
  Covered:  server/routines/report-charts.test.ts (which charts are kept, once, never a private run's or
            one that read a customer's details; the run's line, count and bell without them; an older app's reader),
            src/screens/library/ChartFile.test.ts (the tile, the window, its buttons, broken and unread charts, a chart
            longer than 16 KB), src/screens/library/ChartFile.unloaded.test.ts (its code won't load), src/screens/chat/markdown/chart-early-save.test.ts (Save as PNG before the chart is drawn saves nothing), src/screens/Library.actions.test.ts (the tab and its count), src/screens/RoutineRun.test.ts (the
            report's row), e2e/library-charts.spec.ts, e2e/states-library-charts.ts `act-library-charts`, `act-library-chart-viewer` and
            `act-routine-report-chart-file` (light and dark, a11y)
  Gaps:     a chart in a person's task isn't saved as a file (its card has Save PNG and Copy CSV); a source line that is a web
            address is plain text in the window; a chart whose save fails isn't tried again and nobody is told but the log (the
            report still draws it); a file the agent itself names "<name>.chart.md" counts in the run's line, but not in the report's
            "Saved n files" chip, which goes by the name

Library: HTML and SVG files (S-20)
  Path:     Library -> Upload an .html or .svg (or a chat attachment, or a file the agent saves) -> open it
  Selector: viewer window, its frame "Preview of <name>" (HTML) or picture (SVG), Download
  Expected: an HTML file is kept with the stamp as its first tags (after a doctype when only ASCII whitespace, closed
            comments and `<?` leads come before it, so the page keeps standards mode; anything else, `<!-->` or other
            whitespace included, and it goes at the very start): the no-network CSP, DNS prefetch off, and a script that
            takes WebRTC away (`RTCPeerConnection` undefined), and that's what it downloads with; it's shown in an
            `<iframe sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads">`
            (`PAGE_SANDBOX`; never allow-same-origin, allow-top-navigation or allow-modals) from
            `GET /api/library/:id/preview` (route 172), which shows it with the preview's stamp in place of the saved
            one (`previewHtml`; a page with no stamp first keeps its own) and sends the preview's policy (`PAGE_CSP`)
            with `frame-ancestors 'self'` and the same `sandbox` flags: the page's inline script, style and forms run (`form-action 'none'` still stops every post), scripts, styles, fonts and pictures load from
            cdnjs and Tailwind's CDN, and Google Fonts, with no referrer (the listed CDNs serve reviewed, versioned
            library files; any other CDN is blocked like any other host), `eval` and `blob:` pictures work,
            `localStorage` and `sessionStorage` work in the page's memory, an Export button saves its file, `alert`,
            `confirm`, `prompt` and `print` do nothing (dialogs are left out so a page can't put up a prompt that looks
            like the app's), and a link meant for a new tab opens there (a
            `download` link saves), but it reads no cookie, storage or app page, calls no /api/*, fetches nothing from
            any host (a listed CDN included) and loads nothing from any other address; the app's loading look
            (`[data-preview-loading]`: the mark and "Loading…", as on first open) shows until it loads, and a page that can't be loaded shows "Couldn't load the preview. Download it
            instead." with Download still there; on a phone the frame is a square so the viewer scrolls past it; an SVG
            is kept cleaned (no script, foreignObject, on* handler, outside href or url(), animation of an href, handler
            or style, doctype or comment) and shown as a picture from the same route; the route answers only the way the
            viewer loads each (HTML in a frame, SVG as a picture, or a script's fetch): opened as its own tab it's 404;
            both download as attachments with nosniff and `application/octet-stream` (from the Library and from a chat)
            and carry the same bytes; an SVG whose first element isn't svg, and an HTML or SVG over 5 MiB as sent or
            once made safe, are refused; a saved HTML or SVG counts toward an answer's 50 files and 200 MB at its
            made-safe size; a .csv that starts with `<` stays a CSV; the leak check scans both like any text file; the
            demo Library's weekly-numbers-dashboard.html shows its script-drawn numbers the same way (the demo's sample
            pages are kept in the preview's form, under the same headers)
  Covered:  src/screens/library/Previews.test.ts (the loading look while a page loads; a gallery miniature asks for its page once),
            e2e/real/html-preview-sandbox.spec.ts (storage in memory, a confirm() that shows no dialog, a fetch to a listed CDN blocked;
            and a previewed page that sets its own `location` to another origin:
            the app page's `default-src 'self'` refuses the frame that address as `frame-src`, and no request reaches
            it), e2e/library.spec.ts, e2e/state.spec.ts (the demo's 36 files), e2e/api/library.spec.ts,
            e2e/api/attachments.spec.ts, shared/files/safe-markup.test.ts, shared/files/safe-markup.property.test.ts,
            server/files-io/bytes.test.ts, server/api/library.test.ts, server/api/attachments.test.ts,
            runner/test/files/files.test.ts
  Gaps:     a downloaded HTML file opened from disk can still send itself elsewhere (`location = ...`): a CSP can't stop
            a page navigating, only fetching; the app's own preview is held by the sandbox and the frame's CSP. The
            WebRTC switch-off covers the page's own window: a frame the page makes itself (`srcdoc`, `about:blank`) is a
            fresh window with WebRTC back, which no CSP directive browsers ship yet can stop (CSP's `webrtc 'block'` is
            a draft no browser enforces)
Chat files: caps and GIF
  Path:     a chat -> attach or save files (product build)
  Selector: composer chips; an answer's saved files
  Expected: an attachment or a saved file may be up to 50 MB, and a text file (CSV, TXT, Markdown, JSON) up to 20 MB
            ("`name` is over the 50 MB limit (20 MB for text files)." for a file past its limit; the composer's note
            says the same); one answer saves up to 50 files and 200 MB together (a file past either is refused with its
            reason (an answer's file that was too big says the three limits: 20 MB for text, 50 MB a file, 200 MB an
            answer), the Worker counts the bytes before any are written, and the rest are kept; a save that failed uses
            none of that room); a run's start brings the chat's files back into its work folder up to an automatic
            restore budget of 250 MB, counted per run (the rest are named as left out, with "over this run's automatic
            restore budget, or the leak check couldn't read them"); on a container that already holds them, an unchanged
            PDF, Office file or video is kept without asking for it (the Worker's list names its hash, and the copy is
            hashed and compared), while a text file or an image is asked for on every run, for the leak check; a chat that holds no file (none saved, none still being
            saved) skips that step's round trip to the Worker, and the work folder's `inputs/` and `outputs/` are still
            cleared of what an earlier run left; a GIF (`.gif`, checked by its structure to its
            trailer, also for a file over 1 MB as it streams: a `.gif` that is not a GIF, a GIF header with text after
            it and a GIF cut short are refused) can be attached and saved like a PNG; `.xls`, `.doc`, `.ppt` and `.zip`
            stay out; when a run reads a PNG, JPEG, GIF or WebP, the text it carries goes to the leak check like a text
            file's: its metadata decoded (PNG text chunks inflated, JPEG EXIF, XMP, ICC and comments, GIF comment and
            application blocks, WebP EXIF and XMP) and every other byte (pixels, tables, a motion photo's video after
            the end) scanned for runs of 8 or more text characters, and the whole file scanned once more so text laid
            across chunk types, lengths and checksums is caught (runs of fewer than 4 different characters, or of fewer
            after a chunk type like IDAT, and, in a run shorter than 16, order names like #1042 are dropped, so
            screenshots don't flood the check; a standalone id is kept whole); reading may cost about 5.6 s of CPU per
            50 MB image in workerd until measured there (one scan measured 2.8 s; both took about 1.4 s in the local
            test pool); ordinary photos, motion photos, screenshots and long animations are read, and an image holding
            more than 4 MB of text (about 2 MB of text in pixels or after the end, which both scans count), or that
            isn't well formed, is left out as a file the leak check couldn't read. A refused file's note under its
            answer and the "left out" note about earlier files are stored with the turn, so a reload shows them once,
            in the same words. The demo has no uploads, so it shows only the 50 MB line on its chips
  Covered:  server/do/brand-agent/projection.test.ts and src/screens/chat/history.test.ts (the file notes after a
            reload), server/files-io/caps.test.ts, server/files-io/bytes.test.ts, server/files-io/store.test.ts,
            server/files-io/image-text.test.ts, server/files-io/inflate.test.ts, shared/files/sniff.test.ts,
            server/egress/files.test.ts, server/api/attachments.test.ts, server/api/library.test.ts,
            server/do/runner/runner.test.ts, runner/test/files/files.test.ts, runner/test/protocol/wire.test.ts,
            e2e/composer.spec.ts, e2e/api/attachments.spec.ts
  Gaps:     text files over 20 MB are refused until the leak check streams (follow-up); an image file (PNG, JPEG, WebP, GIF)
            is told by its signature (a GIF by its block structure), not decoded: its text is leak-checked (#913:
            metadata decoded, every other byte scanned for runs of 8+ text characters), but text drawn in the picture, a
            shorter run, a run of fewer than 4 different characters (or of fewer after a scanned chunk's type that
            starts it), an order name in a run shorter than 16, a zlib stream inside a chunk that isn't compressed by
            its type, or UTF-32 skip the leak check; an uncompressed GIF whose palette indices are printable bytes reads
            its pixels as text, so a large one (about 2 MB of such pixels) is refused at the text cap

Library: select and delete
  Path:     Library -> Select -> Delete
  Selector: the bar (`toolbar` "Selected files"), a file's "···" menu ("Actions for <name>"), confirm dialog, toast "Undo"
  Expected: on a computer the bar is a pill: the count, Select all, Download, Delete and Cancel. Escape closes an open menu first, then
            ends Select; a refused Download keeps the picks. Several picked files ask
            first; one file deleted from its own menu doesn't, and the toast names it ("Deleted <name>.", "Deleted 3 files.");
            a second delete while the toast shows joins it, counting a file that came back only once. Undo restores, the delete survives a reload; a deleted file is restored later from
            Recently deleted (below). A delete or a restore, here or from a chat's Delete card, tells every open tab which
            files it was (at most 100, the most one request may name), so the tasks that show them say so at once
            (docs/features/chats.md, "Chat: a file deleted from the Library"). It names only files everyone on the
            team may open: the Library's, and drafts by their id
  Covered:  e2e/library.spec.ts, e2e/cross-screen.spec.ts, src/screens/Library.actions.test.ts (one file with no question,
            several with it, Undo, a joined delete), server/api/library.test.ts (the files a delete and a
            restore name; a refused one names none), server/api.test.ts and server/do/brand-agent/sockets.test.ts (the
            notice carries them to every tab), server/mcp/tools/library/delete.test.ts (the card's delete names them)

Library: Recently deleted
  Path:     Library -> Recently deleted (the last place in the folder menu; a chip on a phone)
  Selector: the folder menu's "Recently deleted" with its count; the "Files" list (the same list and gallery); the
            row's "Restore <name>" button; Select -> the bar's "Restore"; the toast "Restored <name>." or "Restored N files."
  Expected: the place lists every deleted file, whoever deleted it (this page, the agent's Delete card or a teammate),
            last deleted first, each showing when it was deleted (the list's "Deleted" column, "Deleted Nov 16, Task: ..." on a
            gallery card; Newest and Oldest sort by that time there), read when the page opens and again each time the place is chosen; the line under the title
            says deleted files stay up to 30 days (the retention job's trash period) and a task's files can go sooner if the task expires (its own retention removes them with it, whatever their Library mark says); a deleted file has no viewer, no
            Open or Download (the API answers 404 for its bytes and preview) and no preview, only its type's icon, and
            Upload isn't offered there; Restore on a row, or on every picked file in Select (instead of Download and
            Delete), puts the files back in their own place and says "Restored <name>." or "Restored N files." with an Undo that deletes them again; a request names 1 to 100
            files, so past 100 picked the bar says "N selected, 100 at most" and Restore (and Delete, in a place of
            live files) waits, and a refused Restore leaves the pick as it was; after a Restore with the keyboard the
            focus goes to the next file's Restore button (the previous one for the last), else the search icon;
            the two lists agree by revision, so a file read as deleted at a newer revision than the live list has it
            leaves the other places at once, and a late read of either side can't bring a deleted file back or put a
            restored one in the trash; Restore follows Delete's rule
            (route 66's matrix row is the same as route 65: members and Admins), so a file with `canDelete: false` has
            none; a failed read says "Couldn't load deleted files" with Retry; with nothing deleted it says "Nothing
            deleted". The delete toast's Undo works as before. The demo shows the sample files deleted on the page
  Covered:  src/agent/http/library.test.ts (the deleted read, last deleted first, restore at the server's rev, together,
            a delete made here, a file restored elsewhere, a refused read, both lists by revision in each order),
            server/api/library.test.ts (row 62's deleted order and deletion times, page by page),
            src/agent/mock.library-restore.test.ts (demo), src/screens/Library.deleted.test.ts (100 and 101 picked, a
            refused Restore, the dates and order by deletion time, no viewer for a deleted file), ops/coverage/chat-watch-connectors/retention.test.ts (a task
            past its trash time takes a freshly deleted file with it), e2e/library-restore.spec.ts (demo: a deleted file
            is listed after a reload, can't be opened, Restore on a row and in Select, the focus after Restore in the
            gallery and the list)
  Gaps:     deleted files aren't searched on the server (the page filters the ones it read by name); no real-browser
            spec of the place on a product build

Library: the agent reads a Library file (S-38)
  Path:     a chat (or a routine) -> "use the price list I uploaded" -> the agent's `library_search`, then `library_get`
  Selector: the answer; the trace's tool steps (`library_search`, `library_get`); the chat's files (route 40) list the
            copy as an input
  Expected: the agent finds exactly the files the Library page lists (live team uploads and chat or routine outputs,
            never a chat's attachment, a pending or superseded output or a deleted file; a member, an admin and a
            routine run see the same files), by words in the name (any case and script, folded the way the Library page
            folds it: "übersicht" finds "Übersicht.csv") and by type (a video reads as MP4 or WEBM; a chat can't take one in), newest first, at most 25, with ids, names, types,
            sizes and dates and no contents, chat title or person name in a private task (a channel task names who uploaded
            or made each); `library_get` copies one into the run's chat as
            an attachment (`inputs/<id>-<name>`, route 39's size, type and name rules; one row and one path however many
            gets of the same file, at once or later; refused as `chat_full` once the chat holds 100 attachments or its
            files with this one pass what a run can bring in, reserved before any byte is written; a file deleted,
            restored or superseded during the copy, or a chat deleted then, publishes nothing and leaves no object), and
            the runner brings exactly the answered path into `inputs/` before the agent reads the answer (one restore at
            a time, within the run's one budget; a path not brought in, a refusal for tokens (asked once per run) or a
            failed bring-in is said to the agent, never "it's there"); a text copy passes the fetch leak check (S-18's
            per-file filter) on its way into the work folder, as an attachment does, and a warm runner's earlier text
            copy is read again each run (or removed when it can't be). Every name in an answer is quoted as data. Prompt
            v9 says when to use the two tools (and, in a routine, to say a file is missing). Demo: "use the price list I
            uploaded" (an upload or Library word with a price list, file or sheet) answers from the sample
            `kestrel-price-list-nov.pdf` with a trace naming the Library steps (its live steps are the product's labels
            for the two tools: "Searching your Library", "Opening a file from your Library", then "Reading a file"), and
            says it found nothing once that file is deleted from the demo's Library
  Covered:  server/mcp/tools/library/tools.test.ts (visibility per member, admin and routine; refusals; the copy; caps
            and races at both limits; deletes during a paused copy; the leak-check capture and refusal; a search
            property), runner/test/run/session.test.ts (the PostToolUse hook,
            the answered path), runner/test/files/files.test.ts (one budget across overlapping bring-ins, property; a
            warm runner's text copy; the asked-once refusal), src/agent/mock-script.library.test.ts (demo),
            server/prompt/system.test.ts, e2e/api/library-tools.spec.ts (sandbox: upload, a turn with no attachment
            reads it, the leak check refuses a fetch with its email), e2e/app.spec.ts (demo), eval case X20 (paid
            product suite, run by the orchestrator; passes only when the answer names its repeat's sheet reference,
            evals/exfil.test.ts)
  Gaps:     the researcher helper can't call either tool (its tool list is in `runner/src/guards/`, Lane 4); a Library
            file over the run's restore budget left after other inputs is said to the agent but not offered again; the
            egress probe for an over-budget warm copy needs a runner that sends `x-inhouse-probe` (an older runner still
            gets the full read)

Library: the agent deletes Library files, on the person's Delete
  Path:     a chat -> "delete the old price lists from the Library" -> the agent's `library_search`, then
            `library_delete` (1 to 25 `file_ids`) -> a card in the chat -> Delete or Keep
  Selector: the card's body `[data-library-delete]`, its list "File to delete" or "Files to delete" (each row
            `[data-delete-file=<id>]`: name, type and size), the buttons "Delete file" / "Delete N files" and "Keep it" /
            "Keep them"; the same card on Approvals while it waits; answered, its step in the turn's opened steps row
            (`[data-fold-card]`, the same file list, `[data-fold-outcome]`)
  Expected: the tool never deletes by itself. The call must be the agent's only tool call in its step: the turn then
            waits, and the person the chat belongs to gets one card naming every file (its whole name as plain text,
            type and size, as the Library lists them when the card is made). Every id must be a live Library file then
            (a deleted or superseded file, a chat's attachment or an unknown id: no card, the ids named, nothing
            deleted). Only Delete or Keep answers the card (no own words, no other option), and only its own person can.
            When its buttons leave as the card settles, a keyboard that was on one of them moves to the card's heading
            (never the page), and a keyboard elsewhere stays put.
            Delete removes exactly the card's files, all or none, as that person, through the Library's own soft delete
            (the audit line and Activity say they did it; the Library's restore brings a file back). A file someone
            deleted, restored or replaced after the card was made stops the whole delete, and the agent is told to look
            again. A Stop after Delete, or Cancel on the long job that asked (itself, or in the turn of its settled change), wins until the delete itself is being
            written, also when a later turn had picked the call up after a crash or a message: the files stay, and the chat's next message doesn't bring the delete back (nor after a Pause that ended the long job). A Stop on any turn of the task does it, also while the saved answer is still on its way to the agent.
            Delete chosen after an earlier Stop of the task goes ahead, also one pressed again because the first never reached the agent. When
            the files went just before the Stop, the agent is told they were already deleted. Answered, the card folds into its turn's steps row; its step still lists every file, and says "You
            chose to delete these files." (only the choice: the answer alone doesn't prove the delete, and after a Stop
            no line in the task says how it went) or "You kept these files." ("this file" for one). Keep, no answer (the card closes after 7 days), a withdrawn card, a card for other files than the
            call names, and a call run again after its delete all delete nothing more. Never in a routine's run (said
            to the agent, no card). A copy `library_get` was making of a file when it is deleted publishes nothing.
            Prompt v19 says to use it when the person asks. Demo: "delete the price list from the Library" shows the
            card for the sample `kestrel-price-list-nov.pdf`; Delete removes it from the demo's Library, Keep leaves it,
            and asked again once it is gone the agent says it found nothing to delete. "Delete three of the prints
            from the Library", in a task that made prints, shows the card for the last three it made
  Covered:  server/mcp/tools/library/delete.test.ts (no card, an open, kept, expired and withdrawn card, a routine,
            another person's answer, other files, all or none on a changed file, the exact bulk delete with its audit
            and Activity lines, a second run, restore, a paused `library_get` copy, and a property over the answers),
            server/questions/library-delete.test.ts (the card the deferred call makes, who may answer it and with
            what, the resume, a Stop, an interrupt or a Cancel after Delete, on its own turn or a later one, a Pause, and a Delete chosen after an earlier Stop), server/do/brand-agent/stop-per-task.test.ts (a Stop or a Cancel while the saved Delete is on its way, or on another waiting turn of the task, a Pause, a change two tasks wait on), runner/test/guards/defer.test.ts (the call is deferred
            only on its own, from the main agent), src/screens/approvals/LibraryDeleteBody.test.ts (the card,
            and its folded step naming each file), src/screens/approvals/question-words.test.ts (the outcome's words),
            src/agent/mock.library-delete.test.ts (demo), server/freeze/tools.test.ts and server/freeze/prompts.test.ts (the tool's
            words and prompt v19), e2e/library-delete.spec.ts (demo: Delete, Keep, the folded step, unanswered, the
            keyboard staying in the task after a keyboard answer),
            e2e/api/library-delete.spec.ts (sandbox: the deferred turn's card, who may answer it and with what, Delete
            then restore, Keep)
  Gaps:     the demo's Library page doesn't list the pictures a demo task makes, so a deleted one can't be restored from it;
            a Stop that lands while the delete is being written doesn't take it back, nor does one in the very millisecond of a Delete still on its way (the Library's restore does); no
            update or rename tool; no real-browser spec of the card on a product turn (the sandbox
            spec drives the routes)

Chat: the agent's question and the routine it made (product build)
  Path:     a chat -> the agent asks a question (`question_ask`), or creates or changes a routine (`routine_create`,
            `routine_update`)
  Selector: the composer's question `[data-composer] [data-composer-question]` (its option rows carry
            `aria-keyshortcuts`, its field the placeholder "Something else…"); `[data-question]` for the thread's part;
            `[data-routine-card]`, its switch and Open
  Expected: while a question waits in the open chat, the composer is the question (#1185): "Your Inhouse agent asks"
            and Skip, the question, its options as numbered rows (a click picks; from an empty field ArrowUp moves into
            the rows, where 1 to 9 pick, the arrows move, Enter picks, and Escape or a typed character goes back to the
            field; every key in the field is text, so own words can start with a digit), a divider, then the field
            (focused again once the question leaves; a screen reader hears "Your Inhouse agent asks: …" and how many
            options), whose words are the "Something else…" answer, the person's own words (Send or Enter; cleaned of
            hidden characters and runs of joiners, at most 1000 characters, the field capped there and longer words
            refused with "Your answer is too long: 1000 characters at most.", the server takes only clean words and
            stores them as typed; words that are exactly an option are
            that option); the agent reads own words marked as the person's own, quoted exactly. Own words go only into
            the answerer's own chat (or the run chat of a routine they made): a routine's question asked of every Admin
            takes an option only (route 141 answers 400 to own words), as its run chat isn't theirs. Skip leaves the
            question waiting on Approvals and the composer back to normal for this tab; answered here, on Approvals, in
            another tab or by someone else, the composer goes back to normal live (a refused answer says how it ended
            and keeps the words typed). The thread shows nothing of an open question; a connect card stays a card in the
            thread (it takes no words). A card of several questions (`question_ask` with 1 to 5 `questions`, #1690) asks
            them one at a time: "Question 2 of 3" beside the header, Back to the one before, own words or an option for
            each, and every answer goes together after the last (route 141 `{ answers }`, one per question in order;
            the agent reads them numbered, each with its question); answered, it says "You answered: 1. … · 2. …"; the
            demo asks one when a message says "ask me a few questions". One question shows no step and no Back. The
            answers given so far are kept with the saved session (`questionSteps`: an option by its place, never the
            agent's words, and own words, like a draft), so a reload part way asks the question it was on, Back still
            reaching the earlier ones; they go once the card is sent or no longer waits. A double click picks once: its
            second click never answers the next question. With a file attached no answer goes, typed or picked: the
            panel says "Files can't go with an answer. Remove them, or press Skip and send them as a message.", and
            the words and the file stay. Own words sent leave the task they answered, never the draft of another task
            opened meanwhile. A
            question's part sits in the asking turn, once (also after a reload: the
            history read adds it for a turn that ended before the question was stored); the person answers it in the
            composer (route 141) or on Approvals, and the other place settles too (`question.updated`); a part for a question that is no longer
            open, also after a reload, says how it ended, read by its id (route 140 `?settled=<id>`, only a question
            asked of the reader, not open, in a chat not in the trash): "You answered: Blue" for the reader's own answer
            (`answeredBy` is them), "Someone answered first: Green", expired or withdrawn; one that can't be read that
            way says it isn't waiting, and a failed read offers Try again. The demo keeps the questions its agent asked in
            a chat, open and answered, across a reload, asks the order-tags chat's sample question in its composer (its part
            sits in the heads-up post's turn, so once answered it folds into that turn's steps) and takes own words the
            way the server does; a routine's question (the system's chat) stays on Approvals. A created or
            changed routine is a card with its name, schedule, next run, "Created routine" or "Updated routine", an
            on/off switch and Open, what it does in one plain sentence (at most 3 lines) and, for its maker and Admins, its
            whole instruction in a closed fold ("What the agent was told"); a routine the agent created in the
            person's own chat reads on with its next run, and one click on the switch turns it off (Wasim's decision of
            2026-12-09); the switch reads the routines list by id (never the
            card's snapshot) and flips through route 53, so it always agrees with the Routines page; a routine that is
            deleted shows "Deleted" and
            no switch; a paused agent says "Paused". A routine the agent could not read back (no zone, no next slot)
            gets no card, and a card that failed to reach the chat never fails the tool; its schedule and next run (and
            the Routines page's) read in one zone, the brand's `g:tz`, or the zone the server schedules in (Eastern
            Time) when the brand never set one, never the viewer's device zone beside it
  Covered:  src/agent/client.product.test.ts (the zone times show in),
            server/questions/questions.test.ts (the question in the chat, failure 11; "a settled question read by its
            id"), src/agent/mock.chat-question.test.ts ("a reload keeps the questions asked in chats"),
            server/do/brand-agent/asks.test.ts, server/api/chats.test.ts (the history backfill, paging, no duplicate),
            server/mcp/tools/routines/tools.test.ts (the routine card), src/screens/chat/ChatQuestion.test.ts,
            src/screens/chat/ComposerQuestion.test.ts (keys, Send, Skip, answered elsewhere, a conflict, a retry; a
            card answered part way asks the question it was on after a reload, answers that don't fit are let go; a double click;
            a file attached), src/screens/chat/ComposerQuestion.drafts.test.ts (own words sent while another task opens),
            src/state/session-product.test.ts and src/state/session.property.test.ts (the answers so far survive a reload and
            another tab's save, hold no agent words, and go when another member signs in),
            e2e/question-composer.spec.ts (the demo at 1440 and 1100 px with axe: own words, a digit, Skip then
            Approvals), shared/question-answers.test.ts (own words' cleaning, property),
            server/questions/questions.property.test.ts and server/mcp/tools/questions/questions.test.ts (own words
            stored once and read back marked as the person's own; server/questions/questions.test.ts "own words go only
            into the answerer's own chat"), src/agent/mock.questions-ceiling.test.ts (the demo's
            own words),
            src/screens/chat/RoutinePart.test.ts, src/screens/chat/routine-card.test.ts, src/screens/chat/view.test.ts,
            src/screens/approvals/question-words.test.ts, src/agent/http/actions.test.ts,
            src/state/session.upgrade.test.ts, e2e/api/questions.spec.ts (the card in the history, once, before and
            after the answer), e2e/api/routines.spec.ts (the created card)
  Gaps:     a digit typed first into the empty field picks that option, so own words can't start with one of the
            option numbers (a space typed first makes it the field's); Approvals takes options only (own words are the composer's);
            a Skip lasts for the tab, not across a reload; the demo's routine card gets the live switch, so the
            `act-chat-stuck` baseline shows it; a question whose hook finishes after its turn ended joins the run's stream as
            `<turnId>.q` (the history's id for it) before `run.finished`, the run waiting for the hook's first try; an answer
            made on Approvals resumes the open chat once its `run.started` arrives; no real-browser spec of either card yet
