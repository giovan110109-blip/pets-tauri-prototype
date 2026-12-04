type BoundedResponseOptions = {
  /** Some callers read bounded JSON even for unsuccessful HTTP responses. */
  requireOk?: boolean
  unavailable: string
  tooLarge: string
}

export async function readBoundedResponse(response: Response, maxBytes: number, options: BoundedResponseOptions): Promise<Buffer> {
  if ((options.requireOk && !response.ok) || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new Error(options.unavailable)
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, bytes)
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw new Error(options.tooLarge)
      }
      chunks.push(Buffer.from(value))
    }
  } finally { reader.releaseLock() }
}
