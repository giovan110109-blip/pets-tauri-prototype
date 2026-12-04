import { createHash } from 'node:crypto'

type FileIdentity = { bytes: number; sha256: string }
type ReadCandidate = () => Promise<Buffer | undefined>

// Consult stores in order. Missing, damaged and older files are cache misses;
// neither cache owns the other's lifetime or gets modified by this lookup.
export async function reusableActionBytes(file: FileIdentity, ...readers: ReadCandidate[]) {
  for (const read of readers) {
    const bytes = await read().catch(() => undefined)
    if (bytes?.length === file.bytes && createHash('sha256').update(bytes).digest('hex') === file.sha256) return bytes
  }
}
