const USER_ID = /^[a-f0-9]{24}$/
const GROUP_ID = /^pet-group:[a-f0-9]{24}$/

export function presenceScope(userIds: unknown, conversationId: unknown) {
  if (!Array.isArray(userIds) || !userIds.length || userIds.length > 50 ||
      !userIds.every((id): id is string => typeof id === 'string' && USER_ID.test(id)) ||
      (conversationId !== undefined && (typeof conversationId !== 'string' || !GROUP_ID.test(conversationId)))) return
  return { userIds: [...new Set(userIds)], ...(conversationId === undefined ? {} : { conversationId }) }
}

export async function fetchPetPresence(origin: string, token: string, scope: NonNullable<ReturnType<typeof presenceScope>>) {
  const response = await fetch(new URL('/api/pets/presence', origin), {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5_000),
    headers: { Authorization: 'Bearer ' + token, 'x-request-timestamp': String(Date.now()), 'Content-Type': 'application/json' },
    body: JSON.stringify(scope),
  })
  if (!response.ok) return
  const result = await response.json() as { success?: boolean; data?: { knownIds?: unknown; onlineIds?: unknown } }
  const known = result?.data?.knownIds, online = result?.data?.onlineIds
  if (result?.success !== true || !Array.isArray(known) || !Array.isArray(online)) return
  const requested = new Set(scope.userIds)
  const knownIds = known.filter((id): id is string => typeof id === 'string' && requested.has(id))
  const authorizedIds = new Set(knownIds)
  return { knownIds, onlineIds: online.filter((id): id is string => typeof id === 'string' && authorizedIds.has(id)) }
}
