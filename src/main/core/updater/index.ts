import { existsSync } from 'fs'
import { join } from 'path'
import { ipcMain, net, Notification, powerMonitor } from 'electron'
import i18next from '../../../shared/i18n'
import { mainWindow } from '../../window'
import { managerLogger } from '../../utils/logger'
import { getUpdateHeaders, getUpdateResource } from '../../resolve/autoUpdater'
import { dataDir } from '../../utils/dirs'
import { upgradeCore, canUpgradeCore, coreReadySince } from '../manager'
import { mihomoVersion } from '../mihomoApi'
import { stateStore } from './state'
import { coreTraffic } from './traffic'
import { updateWindow } from './policy'
import { CoreUpdateScheduler } from './scheduler'
import { canEnterUpdate, exclusiveUpdate } from './operations'
import { stableVersion, versionUrl } from './version'

export async function checkRelease(): Promise<{
  current: string
  latest: string
  proxyPort?: number
}> {
  const { data, proxyPort } = await getUpdateResource<string>(versionUrl, {
    headers: getUpdateHeaders('text/plain'),
    responseType: 'text',
    timeout: 15000
  })
  return {
    current: stableVersion((await mihomoVersion()).version),
    latest: stableVersion(data),
    proxyPort
  }
}

let scheduler: CoreUpdateScheduler | undefined

function service(): CoreUpdateScheduler {
  return (scheduler ??= new CoreUpdateScheduler({
    ...stateStore(dataDir()),
    available: () => canUpgradeCore() && canEnterUpdate() && net.isOnline(),
    window: (since) =>
      updateWindow(since, {
        now: Date.now(),
        readySince: coreReadySince(),
        idleSeconds: powerMonitor.getSystemIdleTime(),
        locked: powerMonitor.getSystemIdleState(180) === 'locked',
        traffic: coreTraffic
      }),
    check: checkRelease,
    install: (target, manual, proxyPort) =>
      exclusiveUpdate(async () => {
        await upgradeCore(target, manual, proxyPort)
        void managerLogger.info('Mihomo upgraded to ' + target)
      }),
    notify: (reason, version) => {
      if (!Notification.isSupported()) return
      try {
        new Notification({
          title: 'Mihomo',
          body: i18next.t(
            reason === 'deadline' ? 'mihomo.updateDeadline' : 'mihomo.updatePermission',
            { version }
          )
        }).show()
      } catch (error) {
        void managerLogger.warn('Update notification failed', error)
      }
    },
    changed: () => mainWindow?.webContents.send('core-update-status', scheduler?.status()),
    log: (error) => void managerLogger.warn('Automatic core update failed', error)
  }))
}

export async function manualCoreUpgrade(): Promise<void> {
  const result = await service().run(true)
  if (result === 'latest') throw new Error('already using latest version')
  if (result === 'waiting') throw new Error(i18next.t('mihomo.updateUnavailable'))
}

export function coreUpdateStatus(): Promise<ICoreUpdateStatus> {
  return service().loadStatus()
}

function start(): void {
  service().start(coldStart)
}
function suspend(): void {
  coreTraffic.reset()
  scheduler?.suspend()
}
function resume(): void {
  coreTraffic.reset()
  scheduler?.resume()
}

let coldStart = false
export function initCoreUpdates(): void {
  coldStart = !existsSync(join(dataDir(), 'core.pid'))
  ipcMain.once('core-ready', start)
  powerMonitor.on('suspend', suspend)
  powerMonitor.on('resume', resume)
}

export function stopCoreUpdates(): void {
  ipcMain.off('core-ready', start)
  powerMonitor.off('suspend', suspend)
  powerMonitor.off('resume', resume)
  scheduler?.stop()
}
