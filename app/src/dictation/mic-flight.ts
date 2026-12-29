// The mic's trip between the bar and the setup panel: one object the whole way, so the eye knows where to press next.
// Places are measured from the box's bottom right corner, the one point that stays put while the box grows.
const MS = 420
const MORPH = 'cubic-bezier(.2, .8, .2, 1)'
const RISE = 'cubic-bezier(.4, 0, .2, 1)'
/** The panel's disc, the bar's button, and the disc's gaps from the box's right side and from the field under it. */
const DISC = 56
const DISC_RIGHT = 18
const DISC_BOTTOM = 12

const calm = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function flyMic(box: HTMLElement, o: { up: boolean; flex: boolean; open: boolean; intoCheck: boolean }): void {
  box.querySelector('[data-mic-flight]')?.remove()
  delete box.dataset.micFlying
  const disc = box.querySelector<HTMLElement>('[data-mic-disc]') ?? lastDisc.get(box)?.cloneNode(true) as HTMLElement | undefined
  const mic = box.querySelector<HTMLElement>('[data-composer-mic]')
  if (o.up && disc) lastDisc.set(box, disc)
  if (calm() || !disc || !mic) return
  const edge = box.getBoundingClientRect()
  const at = mic.getBoundingClientRect()
  const inBar = o.flex
    ? { right: (o.open ? 50 : 48) + 18, bottom: (o.open ? 10 : 9) + 18 }
    : { right: edge.right - 1 - at.right + at.width / 2, bottom: edge.bottom - 1 - at.bottom + at.height / 2 }
  const field = box.querySelector<HTMLElement>('textarea')!
  // The height the field is on its way to: in a box that's opening it's still short.
  const overField = o.flex ? 52 + (parseFloat(field.style.height) || field.offsetHeight) : edge.bottom - 1 - field.getBoundingClientRect().top
  const inPanel = { right: box.clientWidth - DISC_RIGHT - DISC / 2, bottom: overField + DISC_BOTTOM + DISC / 2 }
  const flight = document.createElement('div')
  flight.className = 'dictation-flight'
  flight.dataset.micFlight = ''
  flight.setAttribute('aria-hidden', 'true')
  flight.style.right = `${inPanel.right - DISC / 2}px`
  flight.style.bottom = `${inPanel.bottom - DISC / 2}px`
  const rider = document.createElement('div')
  const drawn = disc.cloneNode(true) as HTMLElement
  for (const name of ['role', 'aria-label', 'aria-valuenow', 'data-mic-disc']) drawn.removeAttribute(name)
  rider.append(drawn)
  flight.append(rider)
  box.append(flight)
  box.dataset.micFlying = ''
  const go = (el: HTMLElement, bar: string, easing: string) => {
    const frames = [{ transform: bar }, { transform: 'none' }]
    return el.animate(o.up ? frames : frames.reverse(), { duration: MS, easing, fill: 'both' })
  }
  // Sideways and up on different curves, so the path bends.
  go(flight, `translateX(${inPanel.right - inBar.right}px)`, MORPH)
  const trip = go(rider, `translateY(${inPanel.bottom - inBar.bottom}px) scale(${mic.offsetWidth / DISC})`, RISE)
  if (!o.up) {
    if (o.intoCheck) drawn.dataset.becoming = 'check'
    else drawn.animate([{ backgroundColor: 'var(--fill)' }, { backgroundColor: 'transparent' }], { duration: MS, easing: 'ease', fill: 'both' })
  }
  trip.onfinish = () => {
    flight.remove()
    delete box.dataset.micFlying
  }
}
/** The panel is gone by the time the mic flies back, so its last look is kept. */
const lastDisc = new WeakMap<HTMLElement, HTMLElement>()

/** A started task's box has no height of its own to transition, so it's moved from the height it had. */
export function morphBox(box: HTMLElement, from: number): void {
  const to = box.offsetHeight
  if (calm() || from === to) return
  box.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { duration: MS, easing: MORPH })
}

/** The row over the field is going: its picture fades where it stood, while the box closes over it. */
export function fadeRow(box: HTMLElement): void {
  const row = box.querySelector<HTMLElement>('[data-dictation-row]')
  if (!row || calm()) return
  const picture = row.cloneNode(true) as HTMLElement
  picture.classList.add('dictation-leaving')
  picture.inert = true
  for (const name of ['data-dictation-row', 'data-align', 'role']) picture.removeAttribute(name)
  for (const part of picture.querySelectorAll('[role], [data-mic-disc]')) { part.removeAttribute('role'); part.removeAttribute('data-mic-disc') }
  picture.style.left = `${row.offsetLeft}px`
  picture.style.bottom = `${box.clientHeight - row.offsetTop - row.offsetHeight}px`
  picture.style.width = `${row.offsetWidth}px`
  box.append(picture)
  picture.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, easing: 'ease', fill: 'forwards' }).onfinish = () => picture.remove()
}
