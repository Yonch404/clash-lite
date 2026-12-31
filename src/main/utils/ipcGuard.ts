import { safeProfileId } from './profileId'

export function webUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !URL.canParse(value)) return false
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
}

export function sameDocument(candidate: string, expected: string): boolean {
  try {
    const actual = new URL(candidate)
    const renderer = new URL(expected)
    actual.hash = ''
    renderer.hash = ''
    return actual.href === renderer.href
  } catch {
    return false
  }
}

function checkProfile(item: Partial<IProfileItem>, allowNew = false): void {
  if (
    !item ||
    typeof item !== 'object' ||
    ((!allowNew || item.id !== undefined) && !safeProfileId(item.id))
  )
    throw new Error('Invalid profile id')
  if (item.type === 'remote' && !webUrl(item.url)) throw new Error('Invalid subscription URL')
}

export function checkArguments(channel: string, args: unknown[]): void {
  const [value, second] = args
  switch (channel) {
    case 'coreUpdateStatus':
    case 'mihomoUpgrade':
      if (args.length) throw new Error('Unexpected update arguments')
      break
    case 'openFile':
      if (value !== 'profile' || !safeProfileId(second)) throw new Error('Invalid profile file')
      break
    case 'getProfileItem':
    case 'getProfileStr':
      if (value === undefined) return
      if (!safeProfileId(value)) throw new Error('Invalid profile id')
      break
    case 'setProfileStr':
    case 'removeProfileItem':
    case 'removeProfileUpdater':
    case 'changeCurrentProfile':
      if (!safeProfileId(value) || (channel === 'setProfileStr' && typeof second !== 'string'))
        throw new Error('Invalid profile')
      break
    case 'addProfileItem':
    case 'addProfileUpdater':
    case 'updateProfileItem':
      checkProfile(value as Partial<IProfileItem>, channel === 'addProfileItem')
      break
    case 'setProfileConfig': {
      const config = value as IProfileConfig
      if (
        !Array.isArray(config?.items) ||
        (config.current !== undefined && !safeProfileId(config.current))
      )
        throw new Error('Invalid profile index')
      for (const item of config.items) checkProfile(item)
      break
    }
    case 'fetchIPInfo':
    case 'getImageDataURL':
    case 'measureLatency':
      if (!webUrl(value)) throw new Error('Invalid URL')
      break
    case 'triggerSysProxy':
    case 'setAlwaysOnTop':
      if (typeof value !== 'boolean') throw new Error('Expected boolean')
      break
    case 'patchAppConfig':
    case 'patchControledMihomoConfig':
    case 'patchMihomoConfig':
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid configuration')
      break
  }
}
