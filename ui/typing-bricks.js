;(() => {
  // Sized in the same unscaled CSS pixels as the existing sprite and controls.
  const colors = [
    ['#ffd3bd', '#f1a68b', '#c98069'], // peach
    ['#d9e8b8', '#b5cf8e', '#8ba661'], // pear
    ['#cbe5f3', '#a2cce4', '#729eb9'], // blue
    ['#e7d8f8', '#cbb1e9', '#a28aba'], // lilac
    ['#f8e4a9', '#edc878', '#ba9854'], // honey
    ['#f2cfde', '#e8a9c1', '#b57f99'], // rose
  ]
  const limit = 9
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
  const support = (half, angle) => half * (Math.abs(Math.sin(angle)) + Math.abs(Math.cos(angle)))

  function measure(image, cssWidth, cssHeight, offsetX = 0, offsetY = 0) {
    const {data, width, height} = image
    if (!width || !height || !cssWidth || !cssHeight) return null
    let top = height, bottom = -1
    const rows = []
    for (let y = 0; y < height; y++) {
      let left = width, right = -1, solid = 0
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] < 130) continue
        left = Math.min(left, x)
        right = x
        solid++
      }
      if (solid < 3) continue
      top = Math.min(top, y)
      bottom = y
      rows[y] = [left, right]
    }
    if (bottom - top < 24) return null
    // The hands/keyboard sit near the midpoint of an upright typing pose.
    const start = Math.round(top + (bottom - top) * .54)
    let left = width, right = -1
    for (let y = Math.max(top, start - 5); y <= bottom; y++) {
      if (!rows[y]) continue
      left = Math.min(left, rows[y][0])
      right = Math.max(right, rows[y][1])
    }
    return {
      left: offsetX + left * cssWidth / width, right: offsetX + right * cssWidth / width,
      start: offsetY + start * cssHeight / height, floor: offsetY + (bottom + 1) * cssHeight / height,
    }
  }

  const specialKeys = {
    Control:'Ctrl', Shift:'Shift', Alt:'Alt', AltGraph:'Alt', Meta:'Cmd', OS:'Cmd',
    Fn:'Fn', CapsLock:'Caps', Escape:'Esc', Tab:'⇥', ' ':'␣', Enter:'↵',
    Backspace:'⌫', Delete:'⌦', Insert:'Ins', Home:'Home', End:'End',
    PageUp:'PgUp', PageDown:'PgDn', ArrowLeft:'←', ArrowRight:'→', ArrowUp:'↑',
    ArrowDown:'↓', NumLock:'Num', ScrollLock:'Scrl', PrintScreen:'Prt', Pause:'Pause',
    ContextMenu:'Menu', Help:'Help', Clear:'Clr', AudioVolumeUp:'Vol+',
    AudioVolumeDown:'Vol−', AudioVolumeMute:'Mute', MediaPlayPause:'▶Ⅱ',
    MediaTrackNext:'⏭', MediaTrackPrevious:'⏮', MediaStop:'■',
    Lang1:'かな', Lang2:'英数', KanaMode:'かな',
  }
  const physicalPunctuation = {
    Equal:'=', Minus:'-', BracketLeft:'[', BracketRight:']', Backslash:'\\',
    Quote:"'", Semicolon:';', Comma:',', Period:'.', Slash:'/', Backquote:'\x60',
    NumpadDecimal:'.', NumpadAdd:'+', NumpadSubtract:'-', NumpadMultiply:'*',
    NumpadDivide:'/', NumpadEqual:'=', NumpadEnter:'↵', NumpadComma:',',
    IntlBackslash:'§', IntlYen:'¥', IntlRo:'_',
  }
  const anonymousLabel = "•"
  const namedLabels = new Set([anonymousLabel, ...Object.values(specialKeys), 'F21','F22','F23','F24'])
  function validLabel(label) {
    return typeof label === 'string' && (/^[!-~§¥]$/.test(label) ||
      /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(label) || namedLabels.has(label))
  }
  function keyLabel(event) {
    const el = event.target
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.repeat ||
        el?.isContentEditable || el?.closest?.('input, textarea, select, [role="textbox"]')) return null
    if (Object.hasOwn(specialKeys, event.key)) return specialKeys[event.key]
    const code = typeof event.code === 'string' ? event.code : ''
    const printable = /^(?:Key([A-Z])|(?:Digit|Numpad)([0-9]))$/.exec(code)
    if (printable) return printable[1] ?? printable[2]
    if (Object.hasOwn(physicalPunctuation, code)) return physicalPunctuation[code]
    const label = typeof event.key === 'string' ? event.key.toUpperCase() : null
    return validLabel(label) ? label : null
  }

  function makeBrick(bounds, width, side, random = Math.random, extra = 0) {
    const size = 13 + random() * 2 + extra, half = size / 2
    const safe = half * Math.SQRT2 + 2
    const edge = side < 0 ? bounds.left : bounds.right
    const x = edge + side * (safe + 1 + random() * 3)
    if (x < safe || x > width - safe) return null
    return {
      half, x, y: bounds.start, floor: bounds.floor,
      minX: safe, maxX: width - safe,
      vx: side * (7 + random() * 11), vy: 0, angle: (random() - .5) * .2,
      spin: side * (1 + random() * 2), side, bounces: 0, rest: null, fadeAge: null, age: 0, opacity: 1,
    }
  }

  function advance(brick, seconds) {
    brick.age += seconds
    if (brick.fadeAge !== null) brick.fadeAge += seconds
    else if (brick.age >= 2.6) brick.fadeAge = .18
    if (brick.fadeAge !== null) brick.opacity = clamp(1 - (brick.fadeAge - .18) / .42, 0, 1)
    if (brick.rest !== null) {
      brick.rest += seconds
      return
    }
    // Short substeps prevent a fast falling corner skipping below the floor.
    let remaining = Math.min(.064, Math.max(0, seconds))
    while (remaining > 0 && brick.rest === null) {
      const dt = Math.min(remaining, 1 / 120)
      remaining -= dt
      brick.y += brick.vy * dt + 900 * dt * dt
      brick.vy += 1800 * dt
      brick.x = clamp(brick.x + brick.vx * dt, brick.minX, brick.maxX)
      brick.angle += brick.spin * dt
      const base = brick.floor - support(brick.half, brick.angle)
      if (brick.y < base) continue
      brick.y = base
      if (brick.vy <= 0) continue
      if (brick.vy > 54 && brick.bounces < 2) {
        brick.bounces++
        brick.vy *= -.37
        brick.vx = brick.vx * .64 + brick.side * 9
        brick.spin *= -.47
      } else {
        brick.angle = Math.round(brick.angle / (Math.PI / 2)) * (Math.PI / 2)
        brick.y = brick.floor - brick.half
        brick.rest = 0
        brick.fadeAge ??= 0
      }
    }
  }

  // Separating-axis test for the two rotated squares. Use their actual extents,
  // so touching corners rebound rather than passing through each other.
  function contacts(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y
    const axes = []
    for (const rotation of [a.angle, b.angle]) {
      for (const theta of [rotation, rotation + Math.PI / 2]) {
        const nx = Math.cos(theta), ny = Math.sin(theta)
        const distance = dx * nx + dy * ny
        const depth = support(a.half, theta - a.angle) + support(b.half, theta - b.angle) - Math.abs(distance)
        if (depth <= .001) return []
        const direction = distance < 0 ? -1 : 1
        axes.push({x: nx * direction, y: ny * direction, depth})
      }
    }
    return axes.sort((a, b) => a.depth - b.depth)
  }

  const baseY = body => body.floor - support(body.half, body.angle)
  function room(body, x, y) {
    const horizontal = x > 1e-6 ? (body.maxX - body.x) / x :
      x < -1e-6 ? (body.minX - body.x) / x : Infinity
    const vertical = y > 1e-6 ? (baseY(body) - body.y) / y : Infinity
    return Math.max(0, Math.min(horizontal, vertical))
  }
  function displace(body, dx, dy) {
    body.x = clamp(body.x + dx, body.minX, body.maxX)
    body.y = Math.min(body.y + dy, baseY(body))
    if (body.rest !== null && baseY(body) - body.y > .03) {
      body.rest = null
      body.vx = body.vy = body.spin = 0
    }
  }

  function collide(a, b) {
    const axes = contacts(a, b)
    if (!axes.length) return false
    const n = axes.find(({x,y,depth}) => room(a,-x,-y) + room(b,x,y) >= depth) ?? axes[0]
    const distance = n.depth + .015
    const freeA = room(a, -n.x, -n.y), freeB = room(b, n.x, n.y)
    const splitA = Math.min(freeA, Math.max(distance / 2, distance - freeB))
    const splitB = Math.min(freeB, distance - splitA)
    displace(a, -n.x * splitA, -n.y * splitA)
    displace(b, n.x * splitB, n.y * splitB)
    const ax = a.rest === null ? a.vx : 0, ay = a.rest === null ? a.vy : 0
    const bx = b.rest === null ? b.vx : 0, by = b.rest === null ? b.vy : 0
    const approach = (ax - bx) * n.x + (ay - by) * n.y
    if (approach > 5) {
      const impulse = approach * .62
      for (const [body, vx, vy, sign] of [[a, ax, ay, -1], [b, bx, by, 1]]) {
        body.vx = vx + sign * impulse * n.x
        body.vy = vy + sign * impulse * n.y
        if (body.rest !== null && (Math.abs(body.vx) > 8 || Math.abs(body.vy) > 12)) {
          body.rest = null
          body.spin = 0
        }
      }
    }
    return true
  }

  function simulate(bodies, seconds) {
    let remaining = Math.min(.064, Math.max(0, seconds))
    while (remaining > 0) {
      const step = Math.min(remaining, 1 / 120)
      remaining -= step
      for (const body of bodies) advance(body, step)
      for (let pass = 0; pass < 8; pass++) {
        let touched = false
        for (let i = 0; i < bodies.length; i++) {
          for (let j = i + 1; j < bodies.length; j++) {
            if (bodies[i].opacity > 0 && bodies[j].opacity > 0) touched = collide(bodies[i], bodies[j]) || touched
          }
        }
        if (!touched) break
      }
    }
  }

  function keycapFont(label, size, context, widths) {
    const preferred = label.length === 1 ? 9 : label.length <= 3 ? 7.2 : 6.8
    if (!widths.has(label)) {
      let width = 0
      if (context) {
        const m = context.measureText(label)
        // Reserve both side bearings, including fallback glyphs that overhang.
        width = Math.max(m.width, m.width + 2 * (m.actualBoundingBoxLeft || 0),
          2 * (m.actualBoundingBoxRight || 0) - m.width)
      }
      widths.set(label, (width || (label.length * 8)) / 10)
    }
    // Border, bevel and ink highlight need their own margin at this scale.
    return Math.floor(Math.min(preferred, (size - 4) / widths.get(label)) * 4) / 4
  }

  function mount(layer) {
    if (!layer) return null
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
    const pieces = [], pending = []
    let frame = null, last = null, lastSpawn = -Infinity, side = -1, previousColor = -1
    let bounds = null, fontContext
    const widths = new Map()
    function paint(piece) {
      const {element, body} = piece
      element.style.transform = `translate(${body.x - body.half}px, ${body.y - body.half}px) rotate(${body.angle}rad)`
      element.style.opacity = body.opacity
    }
    function draw(now) {
      const dt = last === null ? 0 : (now - last) / 1000
      last = now
      simulate(pieces.map(piece => piece.body), dt)
      for (let i = pieces.length - 1; i >= 0; i--) {
        const p = pieces[i]
        if (p.body.opacity === 0) { p.element.remove(); pieces.splice(i, 1) }
        else paint(p)
      }
      flush(now)
      frame = pieces.length || pending.length ? requestAnimationFrame(draw) : null
      if (frame === null) last = null
    }
    function flush(now) {
      while (pending.length && now - pending[0].at > 240) pending.shift()
      if (!pending.length || !bounds || pieces.length >= limit || now - lastSpawn < 32) return
      const {label} = pending[0]
      // Give the longer names a little more face area without changing the shape.
      const extra = label.length >= 4 ? 3 : 0
      const roomFor = (direction, padding) => {
        const body = makeBrick(bounds, layer.clientWidth, direction, Math.random, padding)
        return body && pieces.every(piece => !contacts(body, piece.body).length) ? body : null
      }
      const body = roomFor(side, extra) ?? roomFor(-side, extra) ??
        (extra ? roomFor(side, 0) ?? roomFor(-side, 0) : null)
      if (!body) return
      side = -side
      lastSpawn = now
      pending.shift()
      const firstColor = Math.floor(Math.random() * colors.length)
      const index = firstColor === previousColor ? (firstColor + 1) % colors.length : firstColor
      previousColor = index
      const [top, base, edge] = colors[index]
      const element = document.createElement('i')
      element.className = 'typing-brick'
      element.textContent = label
      element.style.width = element.style.height = `${body.half * 2}px`
      element.style.setProperty('--brick-top', top)
      element.style.setProperty('--brick-base', base)
      element.style.setProperty('--brick-edge', edge)
      if (fontContext === undefined) {
        fontContext = document.createElement('canvas').getContext?.('2d') ?? null
        if (fontContext) fontContext.font = '700 10px system-ui, sans-serif'
      }
      element.style.setProperty('--brick-font', `${keycapFont(label, body.half * 2, fontContext, widths)}px`)
      const piece = {element, body}
      paint(piece)
      layer.append(element)
      pieces.push(piece)
    }
    const api = {
      spawn(label, getBounds) {
        if (!validLabel(label) || reduced?.matches || pending.length >= 8) return
        bounds ??= getBounds()
        if (!bounds) return
        const now = performance.now()
        pending.push({label, at: now})
        flush(now)
        if (frame === null) {
          last = now
          frame = requestAnimationFrame(draw)
        }
      },
      resetBounds() { bounds = null; pending.length = 0 },
      clear() {
        if (frame !== null) cancelAnimationFrame(frame)
        frame = last = bounds = null
        lastSpawn = -Infinity
        for (const {element} of pieces) element.remove()
        pieces.length = 0
        pending.length = 0
      },
    }
    reduced?.addEventListener('change', (event) => { if (event.matches) api.clear() })
    return api
  }

  const api = {anonymousLabel, measure, makeBrick, advance, mount, keyLabel, validLabel, contacts, collide, simulate, keycapFont}
  if (typeof module === 'object' && module.exports) module.exports = api
  else globalThis.petTypingBricks = api
})()
