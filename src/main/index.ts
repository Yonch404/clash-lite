import { electronApp } from '@electron-toolkit/utils'
import { app } from 'electron'
import { initI18n } from '../shared/i18n'
import { registerIpcMainHandlers } from './utils/ipc'
import { getAppConfig, patchAppConfig } from './config'
import {
  startCore,
  initAdminStatus,
  registerCoreRestartHandler,
  recoverInterruptedUpgrade
} from './core/manager'
import { isWindowsCoreHelperProcess, runWindowsCoreHelper } from './core/windowsElevated'
import { createTray } from './resolve/tray'
import { init, initBasic, safeShowErrorBox } from './utils/init'
import { initCoreUpdates } from './core/updater'
import { initProfileUpdater } from './core/profileUpdater'
import { startMonitor } from './resolve/trafficMonitor'
import { createLogger } from './utils/logger'
import {
  createWindow,
  mainWindow,
  showMainWindow,
  triggerMainWindow,
  closeMainWindow
} from './window'
import { handleDeepLink } from './deeplink'
import {
  fixUserDataPermissions,
  setupPlatformSpecifics,
  setupAppLifecycle,
  getSystemLanguage
} from './lifecycle'
import { removeLegacySingBoxArtifacts } from './upgradePatches/removeLegacySingBoxArtifacts'
import { dataDir } from './utils/dirs'

const mainLogger = createLogger('Main')

export { mainWindow, showMainWindow, triggerMainWindow, closeMainWindow }

if (isWindowsCoreHelperProcess()) {
  app
    .whenReady()
    .then(runWindowsCoreHelper)
    .catch((error) => {
      mainLogger.error('Failed to run Windows core helper', error)
      app.exit(1)
    })
} else {
  const gotTheLock = app.requestSingleInstanceLock()
  if (!gotTheLock) {
    app.quit()
  }

  async function initApp(): Promise<void> {
    await fixUserDataPermissions()
  }

  initApp().catch((e) => {
    safeShowErrorBox('common.error.initFailed', `${e}`)
    app.quit()
  })

  setupPlatformSpecifics()

  async function initHardwareAcceleration(): Promise<void> {
    try {
      await initBasic()
      const { disableHardwareAcceleration = false } = await getAppConfig()
      if (disableHardwareAcceleration) {
        app.disableHardwareAcceleration()
      }
    } catch (e) {
      mainLogger.warn('Failed to read hardware acceleration config', e)
    }
  }

  initHardwareAcceleration()
  setupAppLifecycle()

  app.on('second-instance', async (_event, commandline) => {
    showMainWindow()
    const url = commandline.pop()
    if (url) {
      await handleDeepLink(url)
    }
  })

  app.on('open-url', async (_event, url) => {
    showMainWindow()
    await handleDeepLink(url)
  })

  const initPromise = (async () => {
    await initBasic()
    await initAdminStatus()

    try {
      const appConfig = await getAppConfig()
      if (!appConfig.language) {
        const systemLanguage = getSystemLanguage()
        await patchAppConfig({ language: systemLanguage })
        appConfig.language = systemLanguage
      }
      await initI18n({ lng: appConfig.language })
      return appConfig
    } catch (e) {
      safeShowErrorBox('common.error.initFailed', `${e}`)
      app.quit()
      throw e
    }
  })()

  app.whenReady().then(async () => {
    electronApp.setAppUserModelId('lite.clash.app')

    await initPromise

    initCoreUpdates()
    registerIpcMainHandlers()

    const createWindowPromise = createWindow()
    const runtimeInitPromise = init().catch((error) => {
      mainLogger.error('Failed to initialize background services', error)
    })

    const coreStartPromise = (async (): Promise<void> => {
      try {
        registerCoreRestartHandler()
        await recoverInterruptedUpgrade().catch((error) =>
          mainLogger.error('Interrupted core recovery failed', error)
        )
        const startPromises = await startCore()
        if (startPromises.length > 0) {
          startPromises[0].then(async () => {
            await initProfileUpdater()
          })
        }
      } catch (e) {
        safeShowErrorBox('mihomo.error.coreStartFailed', `${e}`)
      }
    })()

    const monitorPromise = (async (): Promise<void> => {
      try {
        await startMonitor()
      } catch {
        // ignore
      }
    })()

    await createWindowPromise

    const uiTasks: Promise<void>[] = []

    uiTasks.push(createTray())

    await Promise.all(uiTasks)
    void runtimeInitPromise
    await Promise.all([coreStartPromise, monitorPromise])

    void removeLegacySingBoxArtifacts(dataDir())
      .then((removed) => {
        if (removed.length > 0) {
          mainLogger.info(`Removed legacy sing-box artifacts: ${removed.join(', ')}`)
        }
      })
      .catch((error) => {
        mainLogger.warn(
          'Failed to remove legacy sing-box artifacts; will retry next startup',
          error
        )
      })

    app.on('activate', () => {
      showMainWindow()
    })
  })
}
