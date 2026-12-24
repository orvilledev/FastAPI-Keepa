function clipAncestor(el: HTMLElement): HTMLElement | null {
  let node = el.parentElement
  while (node) {
    const role = node.getAttribute('role')
    if (role === 'log' || role === 'dialog') return node
    node = node.parentElement
  }
  return null
}

/** Keep a floating panel fully inside the nearest chat/dialog clip box. */
export function clampFloatingElement(el: HTMLElement, pad = 8) {
  el.style.translate = '0px 0px'
  el.style.maxWidth = ''
  const clip = clipAncestor(el)
  const bounds = (clip ?? document.documentElement).getBoundingClientRect()
  const maxWidth = Math.max(160, bounds.width - pad * 2)
  if (el.getBoundingClientRect().width > maxWidth) {
    el.style.maxWidth = `${maxWidth}px`
  }
  const rect = el.getBoundingClientRect()
  let dx = 0
  let dy = 0
  if (rect.left < bounds.left + pad) dx = bounds.left + pad - rect.left
  if (rect.right + dx > bounds.right - pad) dx = bounds.right - pad - rect.right
  if (rect.top < bounds.top + pad) dy = bounds.top + pad - rect.top
  if (rect.bottom + dy > bounds.bottom - pad) dy = bounds.bottom - pad - rect.bottom
  if (dx || dy) el.style.translate = `${dx}px ${dy}px`
}
