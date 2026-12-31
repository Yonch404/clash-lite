import { readFile } from 'fs/promises'
import { existsSync } from 'fs'
import { withStableCore } from '../core/updater/operations'
import { atomicWrite, createQueue, withConfigLock } from '../utils/configWrite'
import { controledMihomoConfigPath } from '../utils/dirs'
import { parse, stringify } from '../utils/yaml'
import { generateProfile } from '../core/factory'
import { patchMihomoConfig, restartMihomoLogs } from '../core/mihomoApi'
import { defaultControledMihomoConfig } from '../utils/template'
import { deepMerge } from '../utils/merge'
import { createLogger } from '../utils/logger'

const controledMihomoLogger = createLogger('ControledMihomo')

let controledMihomoConfig: Partial<IMihomoConfig> // mihomo.yaml
const controledMihomoWriteQueue = createQueue()

const CONTROLLED_CONFIG_KEYS: (keyof IMihomoConfig)[] = ['mode', 'mixed-port', 'log-level', 'tun']

function cloneDefaultControledMihomoConfig(): Partial<IMihomoConfig> {
  return JSON.parse(JSON.stringify(defaultControledMihomoConfig)) as Partial<IMihomoConfig>
}

function pickControledMihomoConfig(config: Partial<IMihomoConfig>): Partial<IMihomoConfig> {
  const picked: Partial<IMihomoConfig> = {}

  for (const key of CONTROLLED_CONFIG_KEYS) {
    if (config[key] !== undefined) {
      picked[key] = config[key] as never
    }
  }

  if (picked.tun) {
    picked.tun = { enable: picked.tun.enable ?? true } as IMihomoTunConfig
  }

  return picked
}

function normalizeControledMihomoConfig(config: Partial<IMihomoConfig>): Partial<IMihomoConfig> {
  const normalized = pickControledMihomoConfig(config)

  if (typeof normalized['mixed-port'] !== 'number' || Number.isNaN(normalized['mixed-port'])) {
    normalized['mixed-port'] = defaultControledMihomoConfig['mixed-port']
  }

  if (!['rule', 'global', 'direct'].includes(normalized.mode || '')) {
    normalized.mode = defaultControledMihomoConfig.mode
  }

  if (!['silent', 'error', 'warning', 'info', 'debug'].includes(normalized['log-level'] || '')) {
    normalized['log-level'] = defaultControledMihomoConfig['log-level']
  }

  normalized.tun = {
    enable: normalized.tun?.enable ?? true
  } as IMihomoTunConfig

  return normalized
}

export async function getControledMihomoConfig(force = false): Promise<Partial<IMihomoConfig>> {
  if (force || !controledMihomoConfig) {
    await withConfigLock(async () => {
      const file = controledMihomoConfigPath()
      const parsed = existsSync(file)
        ? parse<Partial<IMihomoConfig>>(await readFile(file, 'utf-8'))
        : {}
      const next = normalizeControledMihomoConfig(
        deepMerge(cloneDefaultControledMihomoConfig(), parsed)
      )
      if (JSON.stringify(next) !== JSON.stringify(parsed)) await atomicWrite(file, stringify(next))
      controledMihomoConfig = next
    })
  }
  return controledMihomoConfig
}

export async function patchControledMihomoConfig(patch: Partial<IMihomoConfig>): Promise<void> {
  return withStableCore(async () => {
    await controledMihomoWriteQueue(async () => {
      patch = pickControledMihomoConfig(patch)

      if (
        'mixed-port' in patch &&
        (typeof patch['mixed-port'] !== 'number' || Number.isNaN(patch['mixed-port']))
      ) {
        delete patch['mixed-port']
      }

      await withConfigLock(async () => {
        const previous = await getControledMihomoConfig()
        const next = normalizeControledMihomoConfig(deepMerge(structuredClone(previous), patch))
        const file = controledMihomoConfigPath()
        await atomicWrite(file, stringify(next))
        try {
          await generateProfile({ controlledConfig: next })
          controledMihomoConfig = next
        } catch (error) {
          await atomicWrite(file, stringify(previous))
          throw error
        }
      })

      // 优先对运行中内核进行热更新，避免无意义重启
      try {
        if (Object.keys(patch).length > 0) {
          await patchMihomoConfig(patch)
        }
        if ('log-level' in patch) {
          await restartMihomoLogs()
        }
      } catch (error) {
        controledMihomoLogger.warn(
          'Hot patch /configs failed, changes will apply on next restart',
          error
        )
      }
    })
  })
}
