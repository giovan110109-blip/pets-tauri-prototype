'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { runInNewContext } = require('node:vm')

const renderer = readFileSync(join(__dirname, '../ui/pet-visitor.js'), 'utf8')


async function simulate({ role = 'jingjing', tile = 'idle', phase = 'enter', reduced = false, loadRun = true, artLength = 4 } = {}) {
  const tileUrl = 'data:image/webp;base64,' + 'A'.repeat(artLength)
  let onVisit, next
  const drawn = []
  const sheet = { naturalWidth: 768, naturalHeight: 624, id: 'tile' }
  const canvas = { getContext: () => ({ scale() {}, clearRect() {}, drawImage: (image, ...args) => drawn.push([image.id, ...args]) }) }
  runInNewContext(renderer, {
    Image: class Image {},
    document: {
      querySelector: () => canvas,
      createElement: () => ({ getContext: () => ({
        drawImage() {},
        getImageData: (x, y) => ({
          data: Uint8ClampedArray.of(tile === 'run' && y < 416 ? x / 192 + 10 : 1, 0, 0, 255),
        }),
      }) }),
    },
    performance: { now: () => 0 },
    requestAnimationFrame: fn => { next = fn; return 1 },
    cancelAnimationFrame() {},
    window: {
      innerWidth: 900, innerHeight: 500, matchMedia: () => ({ matches: reduced }),
      pet: { onSocialVisit: fn => { onVisit = fn }, finishSocialVisit() {} },
      petSocialArt: {
        hasRole: id => id === 'jingjing', source: () => 'idle', flower() {},
        load: async src => {
          if (src === tileUrl) return sheet
          if (src.endsWith('-run.webp')) {
            if (!loadRun) throw new Error('run sheet unavailable')
            return { id: 'builtin-run', naturalWidth: 1536, naturalHeight: 416 }
          }
          return { id: 'snapshot', naturalWidth: 192, naturalHeight: 208 }
        },
      },
    },
  })
  await onVisit({ roleId: role, phase, targetX: 700, targetY: 440, visitArt: tile ? tileUrl : undefined, roleFrame: 'data:image/webp;base64,BBBB' })
  return times => times.map(time => {
    drawn.length = 0
    next(time)
    return drawn[0]
  })
}

test('static visit tile uses the built-in running frames for both directions and keeps the offer tile', async () => {
  const [enter1, enter2, offer, leave] = (await simulate())([150, 250, 1650, 2790])
  assert.equal(enter1[0], 'builtin-run')
  assert.notEqual(enter1[1], enter2[1])
  assert.notEqual(enter1[2], leave[2])
  assert.equal(offer[0], 'tile')
})

test('valid custom run frames still animate at different positions', async () => {
  const [a, b] = (await simulate({ role: 'local-custom', tile: 'run' }))([150, 250])
  assert.equal(a[0], 'tile')
  assert.notEqual(a[1], b[1])
  assert.notEqual(a[5], b[5])
})

test('custom roles without running art present the flower in place, not by sliding idle', async () => {
  const [a, b] = (await simulate({ role: 'local-custom' }))([250, 650])
  assert.equal(a[0], 'tile')
  assert.equal(a[5], b[5])
  assert.notEqual(a[1], b[1])
  const [oldA, oldB] = (await simulate({ role: 'local-custom', tile: null }))([250, 650])
  assert.deepEqual(oldA, oldB)
})

test('missing built-in run assets and reduced-motion visits do not slide', async () => {
  const [a, b] = (await simulate({ loadRun: false }))([250, 650])
  assert.equal(a[5], b[5])
  const [x, y] = (await simulate({ reduced: true, tile: 'run' }))([250, 650])
  assert.deepEqual(x, y)
})

test('expanded visit tile plays, while over-limit artwork safely falls back to still', async () => {
  const [a,b] = (await simulate({role:'local-custom',tile:'run',artLength:480_000}))([150,250])
  assert.equal(a[0],'tile')
  assert.notEqual(a[5], b[5])
  const [big] = (await simulate({role:'local-custom',tile:'run',artLength:480_004}))([150])
  assert.equal(big[0], 'snapshot')
})
