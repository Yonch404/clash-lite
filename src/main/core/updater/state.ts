import { readFile } from 'fs/promises'
import { join } from 'path'
import { atomicWrite } from '../../utils/configWrite'
import { isNewer, stableVersion } from './version'

export interface UpdateState {
  lastCheckedAt: number
  lastSuccessfulUpdateAt: number
  pendingVersion?: string
  pendingSince: number
  failureCount: number
  nextRetryAt: number
  blockedVersion?: string
  blockedUntil: number
  needsPermission: boolean
}

export function initialState(): UpdateState {
  return {
    lastCheckedAt: 0,
    lastSuccessfulUpdateAt: 0,
    pendingSince: 0,
    failureCount: 0,
    nextRetryAt: 0,
    blockedUntil: 0,
    needsPermission: false
  }
}

export function observeVersion(
  state: UpdateState,
  installed: string,
  latest: string,
  now: number
): UpdateState {
  const hasUpdate = isNewer(latest, installed)
  return {
    ...initialState(),
    lastCheckedAt: now,
    lastSuccessfulUpdateAt: state.lastSuccessfulUpdateAt,
    pendingVersion: hasUpdate ? latest : undefined,
    // Releasing another patch must not extend the deadline indefinitely.
    pendingSince: hasUpdate ? state.pendingSince || now : 0,
    needsPermission: hasUpdate && state.needsPermission,
    blockedVersion: state.blockedUntil > now ? state.blockedVersion : undefined,
    blockedUntil: state.blockedUntil > now ? state.blockedUntil : 0
  }
}

export function stateStore(dir: string) {
  const file = join(dir, 'core-update.json')
  return {
    async read(now = Date.now()): Promise<UpdateState> {
      const content = await readFile(file, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!content) return initialState()
      try {
        const raw = JSON.parse(content)
        const time = (value: number, max = now): number =>
          Number.isSafeInteger(value) && value > 0 && value <= max ? value : 0
        const pendingVersion = raw.pendingVersion ? stableVersion(raw.pendingVersion) : undefined
        const tomorrow = now + 86400000
        return {
          lastCheckedAt: time(raw.lastCheckedAt),
          lastSuccessfulUpdateAt: time(raw.lastSuccessfulUpdateAt),
          pendingVersion,
          pendingSince: pendingVersion ? time(raw.pendingSince) || now : 0,
          needsPermission: raw.needsPermission === true && !!pendingVersion,
          failureCount: time(raw.failureCount, 32),
          nextRetryAt: time(raw.nextRetryAt, tomorrow),
          blockedVersion: raw.blockedVersion ? stableVersion(raw.blockedVersion) : undefined,
          blockedUntil: time(raw.blockedUntil, tomorrow)
        }
      } catch {
        return initialState()
      }
    },
    write: (state: UpdateState) => atomicWrite(file, JSON.stringify(state))
  }
}
