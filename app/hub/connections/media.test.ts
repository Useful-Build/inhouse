// Which addresses of a read's answer the hub hands on as media. Ways it could go wrong, written first:
//  - a server with no review, or a tool the review doesn't name, has its links fetched;
//  - the thumbnail and the preview are saved beside the full file (three copies of one picture);
//  - a host that only looks like a listed one (a subdomain, a suffix, another port, a user in front) passes;
//  - the same file under a new signature (every poll signs it anew) goes twice;
//  - an address in prose is taken; an answer with very many files hands on without bound;
//  - a job still queued, running or failed has its address fetched, as does an echoed input, a finished one on a host
//    the review doesn't list, or a listing of the account's generations (a teammate's among them).
import { describe, expect, it } from 'vitest'
import { HIGGSFIELD_MANIFEST } from '../connectors/mcp/manifests/higgsfield'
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

// Higgsfield's plain Generate Image and Generate Video, in the shapes its job reads answered on house (2026-12-17).
// The user, job ids and times are invented; the host is the reviewed one.
const CDN = 'd8j0ntlcm91z4.cloudfront.net'
const USER = 'user_2qFakeUser0000000000000000'
const made = (job: string, ending: 'png' | 'mp4') => `https://${CDN}/${USER}/hf_20261217_223012_${job}.${ending}`
const IMAGE = '0b6f1c2e-7d1a-4c55-9e0a-1f2a3b4c5d6e'
const VIDEO = '5e8d2a10-3b9c-4f71-a2d4-6c7b8a9f0e1d'
const generation = (job: string, type: 'image' | 'video', status: string, rawUrl?: string) => ({
  id: job, type, status, file_name: `hf_20261217_223012_${job}.${type === 'image' ? 'png' : 'mp4'}`, model: type === 'image' ? 'soul-2' : 'kling-4.5',
  ...(rawUrl !== undefined ? { results: { rawUrl } } : {}),
})
/** Sent both ways, as Higgsfield does: structured content, and text that names the address in prose (which never counts). */
const higgsfield = (structuredContent: Record<string, unknown>, prose: string) => resultUrls({ content: [{ type: 'text', text: prose }], structuredContent })

describe("mediaOf: Higgsfield's generate results", () => {
  it('job_status hands on its one generation once it is completed, and nothing before', () => {
    const at = (status: string) => higgsfield({ generation: { ...generation(VIDEO, 'video', status, made(VIDEO, 'mp4')), payment: { credits: 3 } } }, `Status: ${status}`)
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'job_status', at('completed'))).toEqual({ hosts: [...HIGGSFIELD_MANIFEST.mediaHosts!], urls: [made(VIDEO, 'mp4')] })
    for (const status of ['queued', 'in_progress', 'failed', 'nsfw', 'COMPLETED']) expect(mediaOf(HIGGSFIELD_MANIFEST, 'job_status', at(status)), status).toBeNull()
  })

  it('jobs_wait hands on each finished job\'s result_url, and none for a job with no status of its own or one not finished', () => {
    const jobs = [
      { job_id: IMAGE, status: 'completed', type: 'image', result_url: made(IMAGE, 'png') },
      { job_id: VIDEO, status: 'failed', type: 'video', result_url: made(VIDEO, 'mp4') },
      { job_id: '44444444-aaaa-4bbb-8ccc-000000000004', type: 'image', result_url: made('44444444-aaaa-4bbb-8ccc-000000000004', 'png') },
    ]
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'jobs_wait', higgsfield({ jobs }, 'Waited for 3 jobs.'))?.urls).toEqual([made(IMAGE, 'png')])
    // An envelope that says completed never stands in for a job's own status.
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'jobs_wait', higgsfield({ status: 'completed', jobs: [jobs[2]] }, 'Waited.'))).toBeNull()
  })

  it('a finished parent holding an unfinished child saves nothing for the child', () => {
    const child = generation(VIDEO, 'video', 'queued', made(VIDEO, 'mp4'))
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'job_status', higgsfield({ generation: { ...generation(IMAGE, 'image', 'completed'), children: [child] } }, 'Status.'))).toBeNull()
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'jobs_wait', higgsfield({ jobs: [{ job_id: IMAGE, status: 'completed', steps: [{ status: 'in_progress', result_url: made(VIDEO, 'mp4') }] }] }, 'Waited.'))).toBeNull()
  })

  it('only the result path counts: an input the job echoes back under another key is never saved', () => {
    const input = `https://${CDN}/${USER}/upload_reference.png`
    const echoed = { ...generation(VIDEO, 'video', 'completed', made(VIDEO, 'mp4')), params: { input_images: [{ rawUrl: input }], rawUrl: input } }
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'job_status', higgsfield({ generation: echoed }, 'Status.'))?.urls).toEqual([made(VIDEO, 'mp4')])
  })

  it('show_generations saves nothing: it lists the account\'s latest generations, a teammate\'s too, finished or not', () => {
    const items = [generation(IMAGE, 'image', 'completed', made(IMAGE, 'png')), generation(VIDEO, 'video', 'completed', made(VIDEO, 'mp4'))]
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'show_generations', higgsfield({ items }, `Link: ${items[0]!.file_name} (${made(IMAGE, 'png')})`))).toBeNull()
  })

  it('a finished file on any host the review does not list is ignored', () => {
    const elsewhere = ['https://d1other0000000.cloudfront.net', `https://${CDN}.evil.example`, `https://x.${CDN}`, 'https://cdn.higgsfield.ai'].map(o => `${o}/${USER}/hf_20261217_223012_${IMAGE}.png`)
    const jobs = elsewhere.map(result_url => ({ job_id: IMAGE, status: 'completed', type: 'image', result_url }))
    expect(mediaOf(HIGGSFIELD_MANIFEST, 'jobs_wait', higgsfield({ jobs }, 'Waited.'))).toBeNull()
  })

  it('a job read again, and named twice in one answer, hands on the same one address each time', () => {
    const job = { job_id: IMAGE, status: 'completed', type: 'image', result_url: made(IMAGE, 'png') }
    for (let i = 0; i < 3; i++) expect(mediaOf(HIGGSFIELD_MANIFEST, 'jobs_wait', higgsfield({ jobs: [job, job] }, 'Waited.'))?.urls).toEqual([made(IMAGE, 'png')])
  })

  it('the Ads Studio reads still take their full files whatever the run says: the finished status is only for the job reads', () => {
    const S3 = 'prod-ai-cmo.s3.amazonaws.com'
    const full = `https://${S3}/runs/9f2c/1.png?X-Amz-Expires=7200&X-Amz-Signature=abc`
    const run = (status?: string) => answer({ ...(status !== undefined ? { status } : {}), concepts: [{ url: `https://${S3}/runs/9f2c/1.thumb.jpg?X-Amz-Expires=7200`, full_url: full }] })
    for (const status of [undefined, 'running', 'done']) expect(mediaOf(HIGGSFIELD_MANIFEST, 'ads_studio_run_progress', run(status))?.urls, String(status)).toEqual([full])
  })
})
