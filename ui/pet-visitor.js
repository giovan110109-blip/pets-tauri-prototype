'use strict';

(() => {
  const canvas = document.querySelector('canvas')
  const ctx = canvas.getContext('2d')
  const art = window.petSocialArt
  let active = 0
  let raf = 0
  function clamp(n, fallback, min, max) {
    return Math.min(Math.max(min, Number.isFinite(n) ? n : fallback), Math.max(min, max))
  }
  window.pet.onSocialVisit(async (event) => {
    if (!event) return
    const token = ++active
    cancelAnimationFrame(raf)
    const width = window.innerWidth
    const height = window.innerHeight
    // Keep overlay allocations bounded even when the display is 5K.
    const scale = Math.min(window.devicePixelRatio || 1, 1.5, 4096 / Math.max(width, height, 1))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    ctx.scale(scale, scale)
    const px = clamp(event.targetX, width / 2, 85, width - 85)
    const py = clamp(event.targetY, height - 28, 125, height - 15)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const id = event.roleId
    const snapshot = id === 'local-custom' && event.roleFrame?.startsWith('data:image/webp;base64,')
      ? await art.load(event.roleFrame).catch(() => null) : null
    if (token !== active) return
    if (!art.hasRole(id) && !snapshot) { window.pet.finishSocialVisit(); return }
    const leaving = event.phase === 'leave'
    const direction = px < width / 2 ? -1 : 1
    const edge = direction < 0 ? -90 : width + 90
    const img = reduced || snapshot ? null : await art.load('../assets/social-v1/' + id + '-run.webp').catch(() => null)
    const idle = snapshot || await art.load(art.source(id, 'idle')).catch(() => null)
    if (token !== active) return
    const start = performance.now()
    const duration = reduced || (!img && !idle) ? 1280 : leaving ? 1550 : 3000
    function draw(now) {
      if (token !== active) return
      const elapsed = now - start
      ctx.clearRect(0, 0, width, height)
      if (elapsed >= duration) {
        window.pet.finishSocialVisit()
        return
      }
      if (reduced || (!img && !idle)) {
        ctx.globalAlpha = Math.min(1, elapsed / 180, (duration - elapsed) / 250)
        art.flower(ctx, px, py - 46, 58)
      } else {
        const inbound = !leaving && elapsed < 1300
        const outbound = leaving || elapsed > 2275
        const running = inbound || outbound
        let x = px
        if (inbound) x = edge + (px - edge) * (elapsed / 1300)
        if (outbound) {
          const fraction = leaving ? elapsed / 1500 : (elapsed - 2275) / 725
          x = px + (edge - px) * Math.min(1, fraction)
        }
        const heading = inbound ? -direction : direction
        if (img && (running || !idle)) {
          const column = Math.floor(elapsed / 75) % 8
          ctx.drawImage(img, column * 192, heading > 0 ? 0 : 208, 192, 208, x - 67, py - 146, 134, 146)
        } else {
          ctx.drawImage(idle, x - 67, py - 146, 134, 146)
        }
        if (leaving || inbound) art.flower(ctx, x + heading * 42, py - 57, 36)
        else art.flower(ctx, px + 38, py - 22, 38)
      }
      ctx.globalAlpha = 1
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
  })
})()
