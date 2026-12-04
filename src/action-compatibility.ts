type RoleFrames = { id: string; cellWidth?: number; cellHeight?: number }
type ActionFrames = { frameWidth: number; frameHeight: number; frameCount?: number; frameMs?: number }

export function actionRoleMatch(source: string | undefined, expected: string) {
  if (source === undefined) return 'unknown'
  if (source === 'unbound') return 'unbound'
  return source === expected ? 'match' : 'other'
}

export function matchesActionFrames<T extends ActionFrames>(
  action: T, role: RoleFrames,
): action is T & { frameCount: number; frameMs: number } {
  const int = (n: unknown, min: number, max: number) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max
  return action.frameWidth === (role.cellWidth ?? 192) &&
    action.frameHeight === (role.cellHeight ?? 208) &&
    int(action.frameCount, 1, 60) && int(action.frameMs, 40, 1000)
}
