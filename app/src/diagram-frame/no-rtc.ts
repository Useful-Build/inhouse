// First of the frame's code to run (main.ts imports it before anything else, and imports run in order): WebRTC taken
// away, since a CSP has no say over a peer connection's ICE and STUN traffic. The same switch-off an HTML file's stamp
// runs (shared/files/safe-markup.ts HTML_NO_RTC); the frame's srcdoc page can't run that inline script (it inherits the
// app's `script-src 'self'`), so it is here.
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
  Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false })
}
