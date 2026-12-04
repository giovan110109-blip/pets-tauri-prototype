export type SocialPose = 'idle' | 'cheer' | 'loveYou' | 'shy'
export type SocialRecord = {
  id: string; conversationId: string; type: 'visit' | 'photo'; mine: boolean
  senderName: string; createdAt: string; roleId: string; pose?: SocialPose
  status?: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired' | 'unavailable'
  layoutVersion?: 1 | 2; expiresAt?: string; finishedAt?: string; partnerRoleId?: string
  roleFrame?: string; partnerFrame?: string; visitArt?: string; hasVisitArt?: boolean;
  partnerPose?: SocialPose; canReplay?: boolean; canExport?: boolean
}
export const isSocialPose = (value: unknown): value is SocialPose =>
  typeof value === 'string' && ['idle', 'cheer', 'loveYou', 'shy'].includes(value)
export function socialRole(value?: string) {
  return value === 'chibi-glasses' || value === 'jingjing' || value === 'xingjiuqi' ? value : undefined
}
export function isPhotoRoleFrame(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 240_022 ||
      !value.startsWith('data:image/png;base64,')) return false
  const bytes = Buffer.from(value.slice(22), 'base64')
  return bytes.length >= 57 && bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
    bytes.readUInt32BE(16) === 192 && bytes.readUInt32BE(20) === 208
}
export function readSocialPhoto(data: unknown): Buffer | undefined {
  const prefix = 'data:image/png;base64,'
  if (typeof data !== 'string' || data.length > 5_600_000 || !data.startsWith(prefix)) return
  const raw = data.slice(prefix.length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4) return
  const b = Buffer.from(raw, 'base64')
  if (b.length < 57 || b.length > 4 * 1024 * 1024 ||
      b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      b.readUInt32BE(8) !== 13 || b.toString('ascii', 12, 16) !== 'IHDR' ||
      b.readUInt32BE(16) !== 1024 || b.readUInt32BE(20) !== 768 ||
      b.subarray(-12).toString('hex') !== '0000000049454e44ae426082') return
  return b
}
