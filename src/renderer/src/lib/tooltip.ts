// One shared hover tooltip for the whole app. It shows the name of what is under the pointer:
// the element's `title` (or `data-tip`), or the `aria-label` of an icon-only control.
// It appears faster than the native tooltip, which also does not show in all Electron states.

const DELAY_MS = 350
const GAP = 6
const EDGE = 8

/** The name to show for `el`, or null when it should get no tooltip (`data-no-tip` turns it off) */
function textOf(el: HTMLElement): string | null {
  if (el.hasAttribute('data-no-tip')) return null
  // Move `title` to `data-tip`, so the slow native tooltip does not show as well
  if (el.title) {
    el.dataset.tip = el.title
    el.removeAttribute('title')
  }
  if (el.dataset.tip) return el.dataset.tip
  const aria = el.getAttribute('aria-label')
  // Icon-only controls (no visible words) have only their aria-label as a name
  if (aria && (el.textContent ?? '').trim().length <= 2) return aria
  return null
}

const targetOf = (node: EventTarget | null): HTMLElement | null =>
  node instanceof Element ? node.closest<HTMLElement>('[title], [data-tip], [aria-label]') : null

export function startTooltips(): void {
  const tip = document.createElement('div')
  tip.className = 'tooltip'
  tip.setAttribute('role', 'tooltip')
  document.body.appendChild(tip)

  let timer = 0
  let current: HTMLElement | null = null

  const hide = (): void => {
    clearTimeout(timer)
    tip.classList.remove('show')
    current = null
  }

  const show = (el: HTMLElement, text: string): void => {
    if (!el.isConnected) return
    tip.textContent = text
    const r = el.getBoundingClientRect()
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    // Below the element; above it when there is no room below
    let top = r.bottom + GAP
    if (top + h > window.innerHeight - EDGE) top = r.top - GAP - h
    const left = Math.min(window.innerWidth - EDGE - w, Math.max(EDGE, r.left + r.width / 2 - w / 2))
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
    tip.classList.add('show')
  }

  document.addEventListener(
    'pointerover',
    (e) => {
      const el = targetOf(e.target)
      if (el === current) return
      hide()
      if (!el) return
      const text = textOf(el)
      if (!text) return
      current = el
      timer = window.setTimeout(() => show(el, text), DELAY_MS)
    },
    true
  )
  document.addEventListener(
    'pointerout',
    (e) => {
      if (current && !current.contains(e.relatedTarget as Node | null)) hide()
    },
    true
  )
  for (const type of ['pointerdown', 'keydown', 'wheel', 'scroll'] as const) document.addEventListener(type, hide, true)
  window.addEventListener('blur', hide)
}
