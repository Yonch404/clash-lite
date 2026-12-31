export const versionUrl = 'https://github.com/MetaCubeX/mihomo/releases/latest/download/version.txt'

export function stableVersion(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/u.test(value.trim())
  )
    throw new Error('Invalid stable Mihomo version')
  return 'v' + value.trim().replace(/^v/u, '')
}

export function isNewer(candidate: string, installed: string): boolean {
  const parts = (value: string): number[] => stableVersion(value).slice(1).split('.').map(Number)
  const remote = parts(candidate)
  const local = parts(installed)
  for (let i = 0; i < 3; i++) if (remote[i] !== local[i]) return remote[i] > local[i]
  return false
}
