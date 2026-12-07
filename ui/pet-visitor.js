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
  const TILE = /^data:image\/webp;base64,/
  const VISIT_ART_MAX_CHARS = 480_000 + 23
  // A visit tile can contain copies of the idle frame when the sender had no
  // usable run clip. Its dimensions alone do not make it an animation.
  function hasRunningFrames(tile) {
    try {
      const sample = document.createElement('canvas')
      sample.width = 768
      sample.height = 624
      const pixels = sample.getContext('2d', { willReadFrequently: true })
      pixels.drawImage(tile, 0, 0)
      const frame = (col, row) => pixels.getImageData(col * 192, row * 208, 192, 208).data
      const idle = frame(0, 2)
      const same = (a, b) => a.every((value, i) => value === b[i])
      return [0, 1].every(row => {
        let first = null
        for (let col = 0; col < 4; col++) {
          const data = frame(col, row)
          if (!data.some((value, i) => i % 4 === 3 && value > 24) || same(data, idle)) continue
          if (first && !same(data, first)) return true
          first ??= data
        }
        return false
      })
    } catch {
      return false
    }
  }
  const travelIn = 1300, gestureTime = 1100, travelOut = 760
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
    const id = event.roleId, builtin = art.hasRole(id)
    const load = (source) => art.load(source).catch(() => null)
    let tile = !reduced && id && (builtin || id === 'local-custom') && typeof event.visitArt === 'string' &&
      event.visitArt.length <= VISIT_ART_MAX_CHARS && TILE.test(event.visitArt) ? await load(event.visitArt) : null
    if (tile && (tile.naturalWidth !== 768 || tile.naturalHeight !== 624)) tile = null
    if (token !== active) return
    const tileRuns = Boolean(tile && hasRunningFrames(tile))
    const [snapshot, run, idle, wave] = await Promise.all([
      !tile && id === 'local-custom' && typeof event.roleFrame === 'string' &&
        event.roleFrame.length <= 240_023 && TILE.test(event.roleFrame) ? load(event.roleFrame) : null,
      !tileRuns && !reduced && builtin ? load('../assets/social-v1/' + id + '-run.webp') : null,
      !tile && builtin ? load(art.source(id, 'idle')) : null,
      !tile && !reduced && builtin ? load(id === 'chibi-glasses' ? '../assets/spritesheet.webp'
        : '../assets/roles/' + id + '/spritesheet.webp') : null,
    ])
    if (token !== active) return
    if (!tile && !snapshot && !idle && !run) { window.pet.finishSocialVisit(); return }
    const leaving = event.phase === 'leave'
    const animated = tileRuns || Boolean(run && run.naturalWidth === 1536 && run.naturalHeight === 416)
    const direction = px < width / 2 ? -1 : 1
    const edge = direction < 0 ? -90 : width + 90
    const start = performance.now()
    const duration = reduced || !animated ? 1280 : leaving ? 1550 : travelIn + gestureTime + travelOut
    function cell(sheet, col, row, x) {
      ctx.drawImage(sheet, col * 192, row * 208, 192, 208, x - 67, py - 146, 134, 146)
    }
    function draw(now) {
      if (token !== active) return
      const elapsed = Math.max(0, now - start)
      ctx.clearRect(0, 0, width, height)
      if (elapsed >= duration) {
        window.pet.finishSocialVisit()
        return
      }
      if (reduced) {
        ctx.globalAlpha = Math.min(1, elapsed / 180, (duration - elapsed) / 250)
        if (idle || snapshot) ctx.drawImage(idle || snapshot, px - 67, py - 146, 134, 146)
        art.flower(ctx, px + 38, py - 22, 38)
      } else if (!animated) {
        ctx.globalAlpha = Math.min(1, elapsed / 180, (duration - elapsed) / 250)
        if (tile) cell(tile, leaving ? 0 : 1 + Math.min(2, Math.floor(elapsed / 320)), 2, px)
        else if (idle || snapshot) ctx.drawImage(idle || snapshot, px - 67, py - 146, 134, 146)
        art.flower(ctx, px + 38, py - 22, 38)
      } else {
        const inbound = !leaving && elapsed < travelIn
        const outbound = leaving || elapsed >= travelIn + gestureTime
        const running = inbound || outbound
        let x = px
        if (inbound) x = edge + (px - edge) * (elapsed / travelIn)
        if (outbound) {
          const fraction = leaving ? elapsed / duration : (elapsed - travelIn - gestureTime) / travelOut
          x = px + (edge - px) * Math.min(1, fraction)
        }
        const heading = inbound ? -direction : direction
        const rest = Math.max(0, elapsed - travelIn)
        if (running && tileRuns) {
          cell(tile, Math.floor(elapsed / 105) % 4, heading > 0 ? 0 : 1, x)
        } else if (!running && tile) {
          cell(tile, rest < 80 ? 0 : 1 + Math.min(2, Math.floor((rest - 80) / 320)), 2, x)
        } else if (run && (running || !idle)) {
          cell(run, Math.floor(elapsed / 75) % 8, heading > 0 ? 0 : 1, x)
        } else if (!running && wave && wave.naturalWidth >= 576 && wave.naturalHeight >= 832) {
          cell(wave, [0, 1, 2, 1, 2, 1, 0][Math.min(6, Math.floor(rest / 145))], 3, x)
        } else if (idle || snapshot) {
          ctx.drawImage(idle || snapshot, x - 67, py - 146, 134, 146)
        }
        if (leaving || inbound) {
          art.flower(ctx, x + heading * 42, py - 57, 36)
        } else {
          const drop = Math.min(1, rest / 390), hand = -direction * 42
          art.flower(ctx, px + hand + (38 - hand) * drop, py - 57 + 35 * drop, 36 + 2 * drop)
        }
      }
      ctx.globalAlpha = 1
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
  })
})()
