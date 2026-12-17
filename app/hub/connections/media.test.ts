// Which addresses of a read's answer the hub hands on as media. Ways it could go wrong, written first:
//  - a server with no review, or a tool the review doesn't name, has its links fetched;
//  - the thumbnail and the preview are saved beside the full file (three copies of one picture);
//  - a host that only looks like a listed one (a subdomain, a suffix, another port, a user in front) passes;
//  - the same file under a new signature (every poll signs it anew) goes twice;
//  - an address in prose is taken; an answer with very many files hands on without bound.
import { describe, expect, it } from 'vitest'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { resultUrls } from '../connectors/mcp/result-urls'
import { MEDIA_MAX_URL_CHARS, MEDIA_MAX_URLS, mediaOf } from './media'

const HOST = 'media-bucket.storage.example'
const reviewed: McpManifest = { endpoint: 'https://mcp.studio.example/mcp', settings: {}, tools: {}, mediaHosts: [HOST], mediaFields: { run_progress: ['full_url'] } }
const signed = (path: string, sig = 'a1') => `https://${HOST}/${path}?X-Sig=${sig}&X-Expires=7200`
const concept = (n: number, sig?: string) => ({ url: signed(`runs/7/${n}.thumb.jpg`, sig), preview_url: signed(`runs/7/${n}.min.jpg`, sig), full_url: signed(`runs/7/${n}.png`, sig), width: 1744, height: 2336 })
/** The addresses of an answer sent both ways, as a server does: what `mediaOf` is handed (connections/call.ts). */
const answer = (structuredContent: Record<string, unknown>) => resultUrls({ content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent })

describe('mediaOf', () => {
  it('hands on only the full file of each picture, once, though the server sent the data as text and as JSON', () => {
    expect(mediaOf(reviewed, 'run_progress', answer({ status: 'done', concepts: [concept(1), concept(2)] }))).toEqual({ hosts: [HOST], urls: [signed('runs/7/1.png'), signed('runs/7/2.png')] })
  })

  it('a server with no review, a review with no hosts or no fields, and a tool the review does not name hand on nothing', () => {
    const a = answer({ concepts: [concept(1)] })
    expect(mediaOf(null, 'run_progress', a)).toBeNull()
    expect(mediaOf({ ...reviewed, mediaHosts: [] }, 'run_progress', a)).toBeNull()
    expect(mediaOf({ ...reviewed, mediaFields: {} }, 'run_progress', a)).toBeNull()
    expect(mediaOf(reviewed, 'get_run', a)).toBeNull()
    // A tool named like an object's own member is not a reviewed tool.
    expect(mediaOf(reviewed, 'constructor', a)).toBeNull()
    expect(mediaOf(reviewed, 'run_progress', answer({ status: 'running', concepts: [] }))).toBeNull()
  })

  it('only the exact host passes: no subdomain, suffix, port, user or other scheme', () => {
    const urls = [`https://x.${HOST}/1.png`, `https://${HOST}.evil.example/1.png`, `https://${HOST}:8443/1.png`, `https://user@${HOST}/1.png`, `https://user:pw@${HOST}/1.png`, `http://${HOST}/1.png`, `https://evil.example/?u=https://${HOST}/1.png`]
    expect(mediaOf(reviewed, 'run_progress', answer({ items: urls.map(full_url => ({ full_url })) }))).toBeNull()
    // The control: the exact host in the same shape passes, with the explicit default port read as none.
    expect(mediaOf(reviewed, 'run_progress', answer({ items: [{ full_url: `https://${HOST}:443/1.png` }] }))?.urls).toEqual([`https://${HOST}/1.png`])
  })

  it('the same file under a new signature, or under two reviewed keys, goes once (the first sighting)', () => {
    const two: McpManifest = { ...reviewed, mediaFields: { run_progress: ['full_url', 'download_url'] } }
    const got = mediaOf(two, 'run_progress', answer({ concepts: [concept(1, 'a1'), concept(1, 'b2'), { download_url: signed('runs/7/1.png', 'c3') }] }))
    expect(got?.urls).toEqual([signed('runs/7/1.png', 'a1')])
    // Another path is another file, whatever its signature.
    expect(mediaOf(two, 'run_progress', answer({ concepts: [concept(1, 'a1'), concept(2, 'a1')] }))?.urls).toEqual([signed('runs/7/1.png', 'a1'), signed('runs/7/2.png', 'a1')])
  })

  it('an address that is both the thumbnail\'s and the full file\'s is the full file', () => {
    const only = signed('runs/7/1.png')
    expect(mediaOf(reviewed, 'run_progress', answer({ concepts: [{ url: only, preview_url: only, full_url: only }] }))?.urls).toEqual([only])
  })

  it('an address in prose, under no field, or too long is not media', () => {
    const full = signed('runs/7/1.png')
    expect(mediaOf(reviewed, 'run_progress', answer({ full_url: `See ${full}`, note: full }))).toBeNull()
    expect(mediaOf(reviewed, 'run_progress', resultUrls({ content: [{ type: 'text', text: full }, { type: 'text', text: JSON.stringify([full]) }] }))).toBeNull()
    expect(mediaOf(reviewed, 'run_progress', answer({ full_url: `https://${HOST}/${'a'.repeat(MEDIA_MAX_URL_CHARS)}` }))).toBeNull()
  })

  it('hands on at most the cap, in the order the answer holds them, and counts the files past it, each once', () => {
    const many = Array.from({ length: MEDIA_MAX_URLS + 9 }, (_, i) => ({ full_url: signed(`runs/7/${i}.png`) }))
    const got = mediaOf(reviewed, 'run_progress', answer({ concepts: many }))
    expect(got?.urls).toEqual(many.slice(0, MEDIA_MAX_URLS).map(c => c.full_url))
    expect(got?.cut).toBe(9)
    const again = Array.from({ length: MEDIA_MAX_URLS + 9 }, (_, i) => ({ full_url: signed(`runs/7/${i}.png`, 'b2') }))
    expect(mediaOf(reviewed, 'run_progress', answer({ concepts: [...many, ...again] }))?.cut).toBe(9)
    // Exactly the cap: nothing was cut, so nothing says so.
    expect(mediaOf(reviewed, 'run_progress', answer({ concepts: many.slice(0, MEDIA_MAX_URLS) }))).not.toHaveProperty('cut')
  })
})
