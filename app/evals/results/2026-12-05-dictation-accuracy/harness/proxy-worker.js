// Local-only proxy for the dictation eval: forwards { model, input } to the AI binding. Runs under `wrangler dev --remote`.
const ALLOWED = new Set(['@cf/myshell-ai/melotts', '@cf/deepgram/aura-2-en', '@cf/openai/whisper-large-v3-turbo'])
export default {
  async fetch(req, env) {
    if (req.method !== 'POST') return new Response('POST only', { status: 405 })
    const { model, input } = await req.json()
    if (!ALLOWED.has(model)) return new Response('model not allowed', { status: 400 })
    try {
      const out = await env.AI.run(model, input)
      if (out instanceof ReadableStream) return new Response(out, { headers: { 'Content-Type': 'audio/mpeg' } })
      return Response.json({ result: out })
    } catch (e) { return new Response(String(e?.message ?? e), { status: 502 }) }
  },
}
