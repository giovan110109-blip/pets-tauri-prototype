type Invalid = () => Error
type WebpChunk = { type: string; start: number; size: number }

// Only container bounds and header fields are shared. Importers decide which
// features, dimensions and layout they allow; this does not decode pixels.
export function* webpChunks(bytes: Buffer, invalid: Invalid): Generator<WebpChunk> {
  const tag = (i: number) => bytes.toString('latin1', i, i + 4)
  if (bytes.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP' ||
      bytes.readUInt32LE(4) + 8 !== bytes.length) throw invalid()
  for (let i = 12; i < bytes.length;) {
    const start = i + 8
    if (start > bytes.length) throw invalid()
    const size = bytes.readUInt32LE(i + 4)
    const end = start + size + (size & 1)
    if (end > bytes.length) throw invalid()
    yield { type: tag(i), start, size }
    i = end
  }
}

export function readWebpCanvas(bytes: Buffer, { start, size }: WebpChunk, invalid: Invalid) {
  if (start !== 20 || size !== 10) throw invalid()
  return { flags: bytes[start], width: bytes.readUIntLE(start + 4, 3) + 1, height: bytes.readUIntLE(start + 7, 3) + 1 }
}

export function readWebpFrame(bytes: Buffer, { type, start, size }: WebpChunk, invalid: Invalid) {
  if (type === 'VP8 ') {
    if (size <= 10 || bytes[start] & 1 || bytes.readUIntBE(start + 3, 3) !== 0x9d012a) throw invalid()
    return { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff, losslessAlpha: false }
  }
  if (type !== 'VP8L' || size <= 5 || bytes[start] !== 0x2f) throw invalid()
  const bits = bytes.readUInt32LE(start + 1)
  if (bits >>> 29) throw invalid()
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, losslessAlpha: Boolean(bits & (1 << 28)) }
}
