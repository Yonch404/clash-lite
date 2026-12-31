import type { TrafficWindow } from './traffic'

export const minute = 60000
export const hour = 60 * minute
export const day = 24 * hour
export const checkInterval = 12 * hour
export const assessment = 5 * minute

export function retryDelay(failures: number, random = Math.random()): number {
  const interval = failures >= 5 ? checkInterval : 30 * minute * 2 ** Math.max(0, failures - 1)
  return Math.min(checkInterval, interval * (0.95 + 0.1 * random))
}

interface Activity {
  now: number
  readySince: number
  idleSeconds: number
  locked: boolean
  traffic: Pick<TrafficWindow, 'quiet'>
}

export function updateWindow(since: number, activity: Activity): 'wait' | 'idle' | 'force' {
  const { now, readySince, idleSeconds, locked, traffic } = activity
  if (!since || !readySince || now < readySince) return 'wait'
  if (now - since >= 7 * day) return 'force'
  if (now - readySince < 10 * minute) return 'wait'
  const relaxed = now - since >= 3 * day
  const localHour = new Date(now).getHours()
  const threshold = relaxed ? 180 : localHour >= 2 && localHour < 6 ? 300 : 600
  if (!locked && !(idleSeconds >= threshold)) return 'wait'
  return traffic.quiet(relaxed, now) ? 'idle' : 'wait'
}
