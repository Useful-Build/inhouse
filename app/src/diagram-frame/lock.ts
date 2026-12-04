// First of the frame's code to run (main.ts imports it before anything else, and imports run in order), before Mermaid
// or any diagram: the page locks itself. It was written with a policy that lets this script load
// (screens/chat/markdown/diagram-policy.ts framePolicy); this adds the locked one, under which nothing loads, this
// script's own address included. The browser enforces every policy a page has, so from here on code in the frame can't
// ask for `/diagram-frame.js?<data>` (a CSP source matches a path, never a query), nor preload or import it.
// The policy is enforced from the moment its <meta> is in the head, and taking the element out later doesn't lift it.
// A page with no head throws here, so the script stops: no Mermaid, no `ready`, and the app gives up on the frame.
import { LOCKED_POLICY } from '../screens/chat/markdown/diagram-policy'

const meta = document.createElement('meta')
meta.httpEquiv = 'Content-Security-Policy'
meta.content = LOCKED_POLICY
document.head.append(meta)
