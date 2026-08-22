import { contextBridge, ipcRenderer, webUtils } from 'electron'

// 允许的 invoke channels 白名单
const validInvokeChannels = [
  // Mihomo API
  'mihomoVersion',
  'mihomoCloseConnection',
  'mihomoCloseAllConnections',
  'mihomoProxies',
  'mihomoGroupSummaries',
  'mihomoGroupDetail',
  'mihomoGroupsSnapshot',
  'mihomoProxyProviders',
  'mihomoChangeProxy',
  'mihomoUpgrade',
  'mihomoProxyDelay',
  'mihomoGroupDelay',
  'patchMihomoConfig',
  'subscribeMihomoLogs',
  'unsubscribeMihomoLogs',
  'subscribeMihomoConnections',
  'unsubscribeMihomoConnections',
  // AutoRun
  'checkAutoRun',
  'enableAutoRun',
  'disableAutoRun',
  // Config
  'getRendererBootstrapState',
  'getAppConfig',
  'patchAppConfig',
  'getControledMihomoConfig',
  'patchControledMihomoConfig',
  'resetAppConfig',
  // Profile
  'getProfileConfig',
  'setProfileConfig',
  'getCurrentProfileItem',
  'getProfileItem',
  'getProfileStr',
  'setProfileStr',
  'addProfileItem',
  'removeProfileItem',
  'updateProfileItem',
  'changeCurrentProfile',
  'addProfileUpdater',
  'removeProfileUpdater',
  'hasUsableCurrentProfile',
  // File
  'getRuntimeConfig',
  'getRuntimeConfigStr',
  'getFilePath',
  'readTextFile',
  'readImageFileDataURL',
  'openFile',
  // Core
  'isCoreReady',
  'restartCore',
  'mihomoHotReloadConfig',
  'startMonitor',
  'quitWithoutCore',
  // System
  'triggerSysProxy',
  'openUWPTool',
  'setupFirewall',
  'getInterfaces',
  'setNativeTheme',
  'copyEnv',
  // Update
  'checkUpdate',
  'downloadAndInstallUpdate',
  'getVersion',
  'platform',
  // Backup
  'exportLocalBackup',
  'importLocalBackup',
  // Theme
  'applyTheme',
  'updateTrayIcon',
  // Window
  'showMainWindow',
  'closeMainWindow',
  'triggerMainWindow',
  'setTitleBarOverlay',
  'setAlwaysOnTop',
  'isAlwaysOnTop',
  'openDevTools',
  'createHeapSnapshot',
  'relaunchApp',
  'quitApp',
  // Misc
  'fetchIPInfo',
  'measureLatency',
  'getImageDataURL',
  'changeLanguage'
] as const

// 允许的 on/removeListener channels 白名单
const validListenChannels = [
  'mihomoLogs',
  'mihomoConnections',
  'mihomoTraffic',
  'mihomoMemory',
  'appConfigUpdated',
  'controledMihomoConfigUpdated',
  'profileConfigUpdated',
  'groupsUpdated',
  'core-started',
  'updateDownloadProgress'
] as const

// 允许的 send channels 白名单
const validSendChannels = ['updateTrayMenu'] as const

type InvokeChannel = (typeof validInvokeChannels)[number]
type ListenChannel = (typeof validListenChannels)[number]
type SendChannel = (typeof validSendChannels)[number]

type IpcListener = (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
const listenerMap = new Map<ListenChannel, Set<IpcListener>>()
const nativeListenerMap = new Map<ListenChannel, IpcListener>()

function ensureNativeListener(channel: ListenChannel): void {
  if (nativeListenerMap.has(channel)) return

  const nativeListener: IpcListener = (event, ...args) => {
    listenerMap.get(channel)?.forEach((listener) => {
      listener(event, ...args)
    })
  }

  nativeListenerMap.set(channel, nativeListener)
  ipcRenderer.on(channel, nativeListener)
}

function removeNativeListenerIfUnused(channel: ListenChannel): void {
  const listeners = listenerMap.get(channel)
  if (listeners && listeners.size > 0) return

  const nativeListener = nativeListenerMap.get(channel)
  if (!nativeListener) return

  ipcRenderer.removeListener(channel, nativeListener)
  nativeListenerMap.delete(channel)
}

// 安全的 IPC API，只暴露白名单内的 channels
const electronAPI = {
  ipcRenderer: {
    invoke: (channel: InvokeChannel, ...args: unknown[]): Promise<unknown> => {
      if (validInvokeChannels.includes(channel)) {
        return ipcRenderer.invoke(channel, ...args)
      }
      return Promise.reject(new Error(`Invalid invoke channel: ${channel}`))
    },
    send: (channel: SendChannel, ...args: unknown[]): void => {
      if (validSendChannels.includes(channel)) {
        ipcRenderer.send(channel, ...args)
      }
    },
    on: (channel: ListenChannel, listener: IpcListener): void => {
      if (validListenChannels.includes(channel)) {
        if (!listenerMap.has(channel)) {
          listenerMap.set(channel, new Set())
        }
        listenerMap.get(channel)?.add(listener)
        ensureNativeListener(channel)
      }
    },
    removeListener: (channel: ListenChannel, listener: IpcListener): void => {
      if (validListenChannels.includes(channel)) {
        listenerMap.get(channel)?.delete(listener)
        removeNativeListenerIfUnused(channel)
      }
    },
    removeAllListeners: (channel: ListenChannel): void => {
      if (validListenChannels.includes(channel)) {
        const listeners = listenerMap.get(channel)
        listeners?.clear()

        const nativeListener = nativeListenerMap.get(channel)
        if (nativeListener) {
          ipcRenderer.removeListener(channel, nativeListener)
          nativeListenerMap.delete(channel)
        }
      }
    }
  },
  process: {
    platform: process.platform
  }
}

const api = {
  webUtils: webUtils
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
