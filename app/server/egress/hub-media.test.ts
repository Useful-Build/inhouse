// The `/hub/` route and a read's media: what the model is told about the files a connected tool's answer named, against
// a fake ReadGateway and a fake save. Expected texts are literals written here. Ways it can fail, written first:
//  1. the files are saved but the model isn't told (it pastes the tool's address, which stops working within hours), or it
//     is told of files that weren't saved;
//  2. a save that throws fails the read, or leaves the model thinking the files were kept; one that isn't wired changes the
//     answer the model reads;
//  3. a tool's own error, the brand's own tool or an answer with no media starts a save;
//  4. our words about the files count against the answer's cap, so a full answer that named a file is refused whole;
//  5. the addresses themselves reach the save changed, or go to it under another connection's name.
import { beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import { framedResult, handleHub, OUTSIDE_RESULT_MAX_BYTES, OUTSIDE_RESULT_NOTE, resetKnownToolsForTests, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'
import type { MediaOutcome, ToolMedia } from './media.ts'
import { RETRY_NOTE, OUTSIDE_SAVED_NOTE, savedWords } from './media-words.ts'
import { GRANT } from './testing/harness.ts'

beforeEach(() => resetKnownToolsForTests())

const SHOPIFY: ToolInfo = { name: 'orders_search', connector: 'shopify', description: 'Search orders.', inputSchema: { type: 'object' }, source: 'shopify:store', trust: 'own' }
const STUDIO: ToolInfo = { name: 'studio_run_progress', connector: 'mcp:studio', description: 'Read a run.', inputSchema: { type: 'object' }, source: 'mcp:studio', trust: 'untrusted' }
const MEDIA: ToolMedia = { hosts: ['media-bucket.storage.example'], urls: ['https://media-bucket.storage.example/runs/7/1.png?sig=a', 'https://media-bucket.storage.example/runs/7/2.mp4?sig=a'] }
const ANSWER = { texts: ['{"status":"done"}'], dropped: 0 }

type Saves = { grant: string; connection: string; media: ToolMedia }[]
function route(answer: HubResult<{ data: unknown }>, media?: HubRouteDeps['media']): HubRouteDeps {
  const hub: ReadGatewayLike = {
    listTools: async (_scope: CallerScope, options) => ({ ok: true, value: [SHOPIFY, STUDIO].filter(t => options?.name === undefined || t.name === options.name) }),
    callTool: async () => answer,
  }
  return { hub, now: () => 1_800_000_000_000, requestId: () => 'req-media', log: () => undefined, ...(media ? { media } : {}) }
}
const saving = (outcome: MediaOutcome, saves: Saves = []): NonNullable<HubRouteDeps['media']> => async (grant, connection, media) => {
  saves.push({ grant: grant.turnId, connection, media })
  return outcome
}
async function call(deps: HubRouteDeps, name = 'studio_run_progress') {
  const request = new Request('http://egress.internal/hub/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }) })
  const body = (await (await handleHub(request, GRANT, deps)).json()) as { result: { content: { text: string }[]; isError?: boolean } }
  return { text: body.result.content[0]!.text, isError: body.result.isError === true }
}
const ok = (data: unknown): HubResult<{ data: unknown }> => ({ ok: true, value: { data } })

describe("a read's media is saved before the model reads the answer", () => {
  it('the model reads the saved names and our note beside the unchanged answer; the save got the addresses as the hub sent them', async () => {
    const saves: Saves = []
    const got = await call(route(ok({ ...ANSWER, media: MEDIA }), saving({ saved: ['studio-0a1b2c3d4e.png', 'studio-5f6a7b8c9d.mp4'], already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 }, saves)))
    expect(got.isError).toBe(false)
    expect(JSON.parse(got.text)).toEqual({
      outside: true, source: 'mcp:studio', note: OUTSIDE_RESULT_NOTE, content: ['{"status":"done"}'],
      saved: { files: ['studio-0a1b2c3d4e.png', 'studio-5f6a7b8c9d.mp4'], note: OUTSIDE_SAVED_NOTE },
    })
    expect(saves).toEqual([{ grant: GRANT.turnId, connection: 'mcp:studio', media: MEDIA }])
    expect(OUTSIDE_SAVED_NOTE).toBe("Inhouse saved these pictures and videos from this answer as files in this chat. The person sees each one in the chat and in the Library. Refer to them by these names, and never give the tool's own addresses for them: those stop working within hours.")
  })

  it('a poll names the files the chat already holds first, and says plainly what was not saved and what is left', () => {
    expect(savedWords({ saved: ['c.png'], already: ['a.png', 'b.png'], failed: 1, retry: 0, left: 3, cut: 0, deleted: 0 })).toEqual({
      files: ['a.png', 'b.png', 'c.png'], note: OUTSIDE_SAVED_NOTE,
      notSaved: "1 file couldn't be saved to this chat. Say so plainly, and don't give the tool's own address for it: those stop working within hours.", more: '3 more files not saved yet. Read this tool again to save them.',
    })
    expect(savedWords({ saved: [], already: [], failed: 2, retry: 0, left: 0, cut: 0, deleted: 0 })).toEqual({ notSaved: "2 files couldn't be saved to this chat. Say so plainly, and don't give the tool's own addresses for them: those stop working within hours." })
    // A failure that may pass says to read again; files past the most one answer hands on say the same read won't help.
    const none = { saved: [], already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 }
    expect(savedWords({ ...none, retry: 1 })).toEqual({ retry: "1 file couldn't be saved this time. Read this tool again to try it again. If that fails too, say so plainly, and don't give the tool's own address." })
    expect(savedWords({ ...none, retry: 2 })?.retry).toBe("2 files couldn't be saved this time. Read this tool again to try them again. If that fails too, say so plainly, and don't give the tool's own addresses.")
    expect(savedWords({ ...none, cut: 8 })).toEqual({ cut: "This answer names at least 8 more files than Inhouse takes from one answer, so they aren't saved, and the same read won't save them. If the tool can answer with fewer files at a time, read it that way. Otherwise say so plainly." })
    // A file the person deleted from the Library is never said to be there, and never offered again.
    expect(savedWords({ ...none, deleted: 1 })).toEqual({ deleted: "1 file from this answer was saved before and the person has since deleted it from the Library, so Inhouse doesn't save it again. Don't offer it, and don't give the tool's own address." })
    expect(savedWords({ ...none, already: ['a.png'], deleted: 2 })).toEqual({
      files: ['a.png'], note: OUTSIDE_SAVED_NOTE,
      deleted: "2 files from this answer were saved before and the person has since deleted them from the Library, so Inhouse doesn't save them again. Don't offer them, and don't give the tool's own addresses.",
    })
    expect(savedWords({ ...none, cut: 1 })?.cut).toBe("This answer names at least 1 more file than Inhouse takes from one answer, so it isn't saved, and the same read won't save it. If the tool can answer with fewer files at a time, read it that way. Otherwise say so plainly.")
    // With none saved, nothing says one was.
    // Nothing came of it: nothing is said.
    expect(savedWords({ saved: [], already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 })).toBeNull()
    expect(framedResult(STUDIO, ANSWER, { saved: [], already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 })).toBe(framedResult(STUDIO, ANSWER))
  })

  it('a save that throws still answers the read, and says none of its files was saved; with none wired the answer is exactly as it always read', async () => {
    const plain = framedResult(STUDIO, ANSWER)
    const thrown = await call(route(ok({ ...ANSWER, media: MEDIA }), async () => { throw new Error('r2 down') }))
    expect(thrown.isError).toBe(false)
    expect(JSON.parse(thrown.text)).toEqual({ ...JSON.parse(plain), saved: { retry: RETRY_NOTE(2) } })
    expect((await call(route(ok({ ...ANSWER, media: MEDIA })))).text).toBe(plain)
    expect(plain).not.toContain('saved')
  })

  it("no save starts for an answer with no media, a tool's own error, or the brand's own tool", async () => {
    const saves: Saves = []
    const save = saving({ saved: ['x.png'], already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 }, saves)
    expect((await call(route(ok(ANSWER), save))).text).toBe(framedResult(STUDIO, ANSWER))
    const failed = await call(route(ok({ ...ANSWER, isError: true, media: MEDIA }), save))
    expect(failed.isError).toBe(true)
    expect(JSON.parse(failed.text)).not.toHaveProperty('saved')
    // The brand's own tool answers its data as it is: a `media` key in it is the store's data, never ours.
    expect((await call(route(ok({ media: MEDIA }), save), 'orders_search')).text).toBe(JSON.stringify({ media: MEDIA }))
    expect(saves).toEqual([])
  })

  it("a media shape the hub never sends is a binding failure: nothing is saved from it", async () => {
    const saves: Saves = []
    const save = saving({ saved: ['x.png'], already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 }, saves)
    for (const media of [{ hosts: [], urls: MEDIA.urls }, { hosts: MEDIA.hosts, urls: [] }, { hosts: MEDIA.hosts, urls: ['x'.repeat(4097)] }, { hosts: MEDIA.hosts, urls: Array.from({ length: 33 }, (_, i) => `https://media-bucket.storage.example/${i}.png`) }, { urls: MEDIA.urls }]) {
      expect(await call(route(ok({ ...ANSWER, media }), save))).toEqual({ isError: true, text: 'internal: internal error' })
    }
    expect(saves).toEqual([])
  })

  it("our words about the files don't count against the answer's cap: a full answer that named files still reads whole", async () => {
    const kept = 'x'.repeat(128 * 1024 - 64)
    const full = { texts: [kept, 'cut here: 70000 more bytes'], dropped: 0 }
    const names = Array.from({ length: 40 }, (_, i) => `studio-${String(i).padStart(10, '0')}.png`)
    const got = await call(route(ok({ ...full, media: MEDIA }), saving({ saved: names.slice(32), already: names.slice(0, 32), failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 })))
    expect(got.isError).toBe(false)
    expect(JSON.parse(got.text)).toMatchObject({ content: full.texts, saved: { files: names } })
    expect(new TextEncoder().encode(framedResult(STUDIO, full)).byteLength).toBeLessThanOrEqual(OUTSIDE_RESULT_MAX_BYTES)
    // An answer over the cap is refused before anything is saved from it.
    const saves: Saves = []
    const over = await call(route(ok({ texts: ['x'.repeat(OUTSIDE_RESULT_MAX_BYTES)], dropped: 0, media: MEDIA }), saving({ saved: ['x.png'], already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 }, saves)))
    expect(over).toMatchObject({ isError: true, text: expect.stringMatching(/^result_too_large: /) })
    expect(saves).toEqual([])
  })
})
