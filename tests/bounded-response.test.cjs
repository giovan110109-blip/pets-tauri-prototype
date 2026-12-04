const test = require('node:test')
const assert = require('node:assert/strict')
const { readBoundedResponse } = require('../build/bounded-response')
const opts = { unavailable: 'unavailable', tooLarge: 'too large' }

function body(chunks, init) {
  let index = 0, cancelled = false
  const response = new Response(new ReadableStream({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(Uint8Array.from(chunks[index++]))
      else controller.close()
    },
    cancel() { cancelled = true },
  }), init)
  return {response, cancelled:()=>cancelled}
}

test('bounded asset reads stop declared and streamed oversize responses and release the lock', async () => {
  const declared = body([[1]], { headers: { 'content-length':'5' } })
  await assert.rejects(readBoundedResponse(declared.response,4,opts), /unavailable/)
  assert.equal(declared.cancelled(),true)
  const streamed = body([[1,2],[3,4,5],[6]])
  await assert.rejects(readBoundedResponse(streamed.response,4,opts), /too large/)
  assert.equal(streamed.cancelled(),true)
  assert.equal(streamed.response.body.locked,false)
})

test('bounded asset readers preserve exact limit and the callers’ HTTP status policy', async () => {
  const accepted = body([[1,2],[3,4]], {status:404})
  assert.deepEqual(await readBoundedResponse(accepted.response,4,opts),Buffer.from([1,2,3,4]))
  assert.equal(accepted.response.body.locked,false)
  const refused = body([[1]], {status:404})
  await assert.rejects(readBoundedResponse(refused.response,4,{...opts,requireOk:true}),/unavailable/)
  assert.equal(refused.cancelled(),true)
})
