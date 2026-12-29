window.runSetup = (path, job) => new Promise(resolve => {
  const w = new Worker(path, { type: 'module' }), out = { clips: [] }
  const end = extra => { w.terminate(); resolve({ ...out, ...extra }) }
  w.onerror = e => end({ failed: `worker error: ${e.message}` })
  w.onmessage = ({ data }) => { if (data.ready) out.ready = data.ready; if (data.clip) out.clips.push(data.clip); if (data.done) end({ failed: data.failed, violations: data.violations }) }
  w.postMessage(job)
})
