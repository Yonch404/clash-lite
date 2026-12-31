import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mockMain } from './mock.mjs'

const calls = []
let online = true
let sysProxy = { mode: 'manual' }
const noop = () => {}
const stubs = (names) => Object.fromEntries(names.split(' ').map((key) => [key, noop]))
mockMain({
  electron: { app: {}, ipcMain: {}, net: { isOnline: () => online } },
  'sysproxy-rs': { triggerAutoProxy: noop, triggerManualProxy: (on) => calls.push(on) },
  '../config': {
    getAppConfig: async () => ({ sysProxy }),
    getControledMihomoConfig: async () => ({}),
    hasUsableCurrentProfile: async () => true
  },
  '../utils/logger': { proxyLogger: { error: noop }, managerLogger: { warn: noop, info: noop } },
  '../window': { mainWindow: null, trustedRenderer: () => false },
  '../utils/dirs': stubs(
    'dataDir coreLogPath mihomoCoreDir mihomoCorePath mihomoProfileWorkDir mihomoTestDir mihomoWorkConfigPath mihomoWorkDir'
  ),
  '../resolve/trafficMonitor': { startMonitor: noop },
  '../utils/init': stubs('ensureRuntimeFiles safeShowErrorBox'),
  '../../shared/i18n': { default: {} },
  './mihomoApi': stubs(
    'startMihomoTraffic startMihomoMemory stopMihomoConnections stopMihomoTraffic stopMihomoLogs stopMihomoMemory startSubscribedMihomoStreams getAxios mihomoVersion requestMihomoUpgrade'
  ),
  './factory': { generateProfile: assert.fail },
  './permissions': stubs(
    'ensureTunCorePrivilege getSessionAdminStatus setStopCoreBeforeAdminRestart initAdminStatus checkAdminPrivileges checkHighPrivilegeCore checkTunCorePrivilege restartAsAdmin showErrorDialog'
  ),
  './process': stubs('cleanupSocketFile verifyProcessOwner waitForCoreReady'),
  './windowsElevated': stubs(
    'getWindowsControllerEndpoint restoreWindowsCore startWindowsElevatedCore stopWindowsElevatedCore'
  ),
  './linuxElevated': stubs(
    'getLinuxControllerEndpoint linuxCoreMaintenance shouldUseLinuxElevatedCoreHelper startLinuxElevatedCore stopLinuxElevatedCore'
  ),
  './dns': { getDefaultDevice: noop }
})

test('last proxy choice survives rapid switches and offline retry', async (t) => {
  const { triggerSysProxy } = await import('../src/main/sys/sysproxy.ts')
  await Promise.all([triggerSysProxy(true), triggerSysProxy(false), triggerSysProxy(true)])
  assert.deepEqual(calls, [false, true, false, false, true])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  online = false
  await triggerSysProxy(true)
  online = true
  await triggerSysProxy(false)
  t.mock.timers.tick(6000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls.slice(5), [false])
})

test('PAC bind failure rejects without crashing', async () => {
  const { startPacServer, stopPacServer } = await import('../src/main/resolve/server.ts')
  sysProxy = { mode: 'auto', host: 'invalid host' }
  try {
    await assert.rejects(startPacServer())
  } finally {
    await stopPacServer()
  }
})

test('core restart deduplication, cancellation and shutdown are serialized', async () => {
  const manager = await import('../src/main/core/manager.ts')
  const pending = manager.restartCore()
  assert.equal(manager.restartCore(), pending)
  await Promise.all([assert.rejects(pending, /superseded|cancelled/), manager.stopCore()])
  assert.equal(manager.isCoreReady(), false)
  await manager.stopCoreForExit()
  assert.throws(() => manager.startCore(), /shutting down/)
  assert.throws(() => manager.restartCore(), /shutting down/)
})
