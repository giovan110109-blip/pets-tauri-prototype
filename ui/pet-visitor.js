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
  const footballArt = new Image()
  footballArt.src = 'football-ball.svg'
  async function flyFootball(event, width, height, token) {
    const finish = () => { if (token === active) window.pet.finishSocialVisit() }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return }
    const ball = footballArt
    try { await ball.decode() } catch { finish(); return }
    if (token !== active) return
    const size = clamp(event.ballSize, 32, 22, 64)
    const x = clamp(event.targetX, width / 2, size / 2, width - size / 2)
    const y = clamp(event.targetY, height - size, size, height - size / 2)
    // All kicks leave to the right. The ball returns from the right and lands by the pet.
    const edge = width + size / 2
    const incoming = event.incoming === true
    const returned = incoming && event.returned === true
    // Low skimmer, normal bounce, double bounce, and high arc, in rotation.
    const profiles = [
      { speed: 1.9, lands: [.34,.52], heights: [.32,.08] },
      { speed: 1.45, lands: [.63,.83], heights: [1.25,.34] },
      { speed: 1.62, lands: [.40,.64,.82], heights: [.9,.48,.20] },
      { speed: 1.18, lands: [.78,.94], heights: [1.85,.16] },
    ]
    const profile = incoming ? { speed: 1.4, lands: [.54,.83], heights: [1.2,.37] }
      : profiles[event.variant] || profiles[0]
    const lift = incoming ? 1 : .93 + Math.random() * .14
    const [headX,headY,headR] = Array.isArray(event.head) ? event.head : []
    const hitX = headX + headR + size * .42
    const hitY = headY - Math.min(3, size * .1)
    const canGraze = incoming && [headX, headY, headR].every(Number.isFinite) && headR >= 4 &&
      headY > size * .58 && hitY < y - size && hitX < width - size / 2
    const graze = !returned && canGraze && Math.random() < .25
    const impactMs = 400, starsMs = 700
    const duration = incoming ? 1080 : 920
    const visibleMs = graze ? Math.max(duration, impactMs + starsMs) : duration
    function bounceAt(t) {
      let start = 0
      for (let i = 0; i < profile.lands.length; i++) {
        const end = profile.lands[i]
        if (t <= end) {
          const phase = (t - start) / (end - start)
          return Math.min(size * profile.heights[i] * lift, Math.max(0, y - size / 2)) * 4 * phase * (1 - phase)
        }
        start = end
      }
      return 0
    }
    function drawDizzyStars(age) {
      const p = age / starsMs
      const orbitY = Math.max(14, headY - headR * .63 - size * .46)
      const radius = headR + size * .33
      ctx.save()
      ctx.globalAlpha = Math.min(1, p * 14 + .12, (1 - p) * 3.1)
      for (let n = 0; n < 3; n++) {
        const angle = Math.PI * p + n * Math.PI * 2 / 3
        const cx = headX + Math.cos(angle) * radius
        const cy = orbitY + Math.sin(angle) * radius * .23 - Math.cos(angle) * radius * .12 - p * 3
        const star = Math.min(11, size * .23) * [1,.76,.60][n] * (.86 + Math.sin(angle + .9) * .14 + .12)
        ctx.beginPath()
        for (let i = 0; i < 8; i++) {
          const a = i * Math.PI / 4 - Math.PI / 2 + p * .35
          const r = i % 2 ? star * .35 : star
          const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r
          if (i === 0) ctx.moveTo(x,y); else ctx.lineTo(x,y)
        }
        ctx.closePath()
        ctx.fillStyle = '#ffe691'
        ctx.strokeStyle = '#b0793b'
        ctx.lineWidth = .95
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    }
    let start, bumped = false
    function draw(now) {
      if (token !== active) return
      if (start === undefined) {
        // Start the clock on the first displayed frame, not during webview/image setup.
        start = now
        if (!incoming) window.pet.notifyFootballContact?.()
      }
      const elapsed = Math.max(0, now - start - (incoming ? 0 : 45))
      const t = Math.min(1, elapsed / duration)
      ctx.clearRect(0, 0, width, height)
      if (elapsed >= visibleMs + (incoming ? 34 : 0)) { finish(); return }
      if (graze && elapsed >= impactMs && !bumped) {
        bumped = true
        window.pet.notifyFootballBump?.()
      }
      const progress = 1 - (1 - t) ** (returned ? 1.65 : profile.speed)
      let px = incoming ? edge + (x - edge) * progress : x + (edge - x) * progress
      const localT = incoming ? Math.max(0, (t - .24) / .76) : t
      // Give a pet parked near the right edge a visible approach too.
      let bounce = returned ? 0 : incoming && t < .24
        ? Math.min(size * 1.6, Math.max(0, y - size / 2)) * (1 - t / .24) ** 1.5
        : bounceAt(localT)
      if (graze) {
        if (elapsed <= impactMs) {
          const phase = elapsed / impactMs
          px = edge + (hitX-edge) * phase
          bounce = (y-hitY) * (.32 + .68 * phase) + Math.sin(Math.PI * phase) * Math.min(size * .6, hitY - size / 2)
        } else {
          const phase = Math.min(1, (elapsed-impactMs)/(duration-impactMs))
          px = hitX + (x-hitX) * phase + Math.sin(Math.PI * phase) * size * .62
          bounce = phase < .68 ? (y-hitY) * (1 - (phase/.68)**1.7)
            : Math.sin(Math.PI * (phase-.68)/.32) * size * .23
        }
      }
      const py = y - bounce
      ctx.fillStyle = 'rgba(19,24,28,' + (.25 - .14 * Math.min(1, bounce / size)) + ')'
      ctx.beginPath()
      ctx.ellipse(px, y + size * .47, size * .36 + bounce * .09, size * .095, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.save()
      ctx.translate(px, py)
      ctx.rotate((px - (incoming ? edge : x)) * 2 / size)
      ctx.drawImage(ball, -size / 2, -size / 2, size, size)
      ctx.restore()
      if (bumped && elapsed < impactMs + starsMs) drawDizzyStars(elapsed - impactMs)
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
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
    if (event.football === true) { await flyFootball(event, width, height, token); return }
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
