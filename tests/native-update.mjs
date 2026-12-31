// Opt in with node --import tsx tests/native-update.mjs <older official Windows mihomo.exe>.
// Only the temporary copy may be replaced. Never use the installed controller, proxy or helpers.
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { mockMain } from './mock.mjs'

assert.equal(process.platform, 'win32')
assert.ok(process.argv[2], 'Pass a trusted older official executable')
const dir = await mkdtemp(join(tmpdir(), 'lite-upgrade-'))
const core = join(dir, 'mihomo.exe')
console.log('Isolated core', core)
const server = createServer()
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const endpoint = {
  host: '127.0.0.1',
  port: server.address().port,
  secret: randomBytes(32).toString('hex')
}
server.close()
await once(server, 'close')
const noop = () => {}
const logger = { info: noop, error: noop, warn: noop, debug: noop }
const stubs = (names) => Object.fromEntries(names.split(' ').map((name) => [name, noop]))
let helperRequest
const helperExit = Promise.withResolvers()
const windows = {
  getWindowsControllerEndpoint: () => endpoint,
  stopWindowsElevatedCore: async () => {
    if (!helperRequest) return
    await rm(dirs.windowsCoreHelperPidPath(), { force: true })
    await Promise.race([
      helperExit.promise,
      delay(6000, undefined, { ref: false }).then(() => assert.fail('helper still running'))
    ])
  },
  startWindowsElevatedCore: async (request) => {
    assert.equal(request.maintenance, true)
    helperRequest = request
    await writeFile(dirs.windowsCoreHelperRequestPath(), JSON.stringify(request))
    const helper = await import('../src/main/core/windowsElevated.ts')
    await helper.runWindowsCoreHelper()
  },
  ensureWindowsElevatedCoreTask: assert.fail,
  isTaskCurrent: async () => true,
  restoreWindowsCore: assert.fail
}
const linux = {
  ...stubs(
    'getLinuxControllerEndpoint startLinuxElevatedCore stopLinuxElevatedCore linuxCoreMaintenance ensureLinuxCoreHelperService'
  ),
  shouldUseLinuxElevatedCoreHelper: () => false
}
const dirs = {
  dataDir: () => dir,
  mihomoCoreDir: () => dir,
  windowsControllerSecretPath: assert.fail,
  windowsCoreHelperRequestPath: () => join(dir, 'request.json'),
  windowsCoreHelperPidPath: () => join(dir, 'helper.pid'),
  coreLogPath: () => join(dir, 'core.log'),
  mihomoCorePath: () => core,
  mihomoProfileWorkDir: () => dir,
  mihomoTestDir: () => dir,
  mihomoWorkConfigPath: () => join(dir, 'config.yaml'),
  mihomoWorkDir: () => dir,
  exeDir: assert.fail,
  exePath: assert.fail,
  isPortable: () => true,
  resourcesFilesDir: () => resolve('extra/files')
}
const loggers = {
  managerLogger: logger,
  proxyLogger: logger,
  appLogger: logger,
  createLogger: () => logger
}
const appWindow = { mainWindow: null, trustedRenderer: () => false }
const ipcMain = new EventEmitter()
let starts = 0
ipcMain.on('core-ready', () => starts++)
mockMain({
  electron: {
    app: Object.assign(new EventEmitter(), { getVersion: () => '1.6.1', exit: helperExit.resolve }),
    dialog: {},
    shell: {},
    ipcMain,
    net: { isOnline: () => true },
    Notification: {},
    powerMonitor: new EventEmitter()
  },
  '../config': {
    getAppConfig: async () => ({}),
    getControledMihomoConfig: async () => ({ 'mixed-port': 0, tun: { enable: false } }),
    hasUsableCurrentProfile: async () => false
  },
  '../utils/logger': loggers,
  '../../utils/logger': loggers,
  '../window': appWindow,
  '../../window': appWindow,
  '../utils/dirs': dirs,
  '../../utils/dirs': dirs,
  './dirs': dirs,
  '../resolve/trafficMonitor': { startMonitor: assert.fail },
  '../resolve/tray': { tray: null },
  '../utils/init': { ensureRuntimeFiles: noop, safeShowErrorBox: assert.fail },
  '../../shared/i18n': { default: { t: (key) => key } },
  '../../../shared/i18n': { default: { t: (key) => key } },
  './factory': { generateProfile: async () => 'work', getRuntimeConfig: noop },
  './permissions': stubs(
    'ensureTunCorePrivilege getSessionAdminStatus setStopCoreBeforeAdminRestart initAdminStatus checkAdminPrivileges checkHighPrivilegeCore checkTunCorePrivilege restartAsAdmin showErrorDialog'
  ),
  './windowsElevated': windows,
  '../windowsElevated': windows,
  './linuxElevated': linux,
  '../linuxElevated': linux,
  './admin': { checkAdminPrivileges: assert.fail },
  './dns': { getDefaultDevice: noop }
})
const manager = await import('../src/main/core/manager.ts')
const api = await import('../src/main/core/mihomoApi.ts')
const updater = await import('../src/main/core/updater/index.ts')
const { fingerprint, backupPath, journal } = await import('../src/main/core/updater/recovery.ts')
const { stopWindowsSuccessor } = await import('../src/main/core/updater/windowsProcess.ts')
try {
  await copyFile(process.argv[2], core)
  const oldHash = await fingerprint(core)
  // An app reinstall can supersede a pending transaction with its bundled binary.
  const marker = journal(dir)
  await marker.write({ hash: 'a'.repeat(64), target: 'v999999.0.0', version: 'v1.0.0' })
  await manager.recoverInterruptedUpgrade()
  assert.equal(await marker.read(), undefined)
  assert.equal(await fingerprint(core), oldHash)
  await writeFile(dirs.mihomoWorkConfigPath(), 'mode: direct\nlog-level: info\n')
  updater.initCoreUpdates()
  await manager.startCore()
  const before = await api.mihomoVersion()
  console.log('Before', before.version)
  const client = await api.getAxios()
  const id = client.interceptors.request.use((request) => {
    if (request.url?.startsWith('/upgrade')) throw new Error('simulated download failure')
    return request
  })
  await assert.rejects(manager.upgradeCore('v999999.0.0', true), /simulated download failure/)
  client.interceptors.request.eject(id)
  assert.equal(starts, 1)
  assert.equal((await api.mihomoVersion()).version, before.version)
  // Simulate an inconsistent release at install time after a successful preflight.
  await assert.rejects(manager.upgradeCore('v999999.0.0', true), /Rolled back Mihomo/)
  assert.equal(await fingerprint(core), oldHash)
  assert.equal((await api.mihomoVersion()).version, before.version)
  console.log('Verified rollback and restart of', before.version)
  const readyBefore = starts
  await Promise.all([updater.manualCoreUpgrade(), updater.manualCoreUpgrade()])
  const after = await api.mihomoVersion()
  console.log('After', after.version)
  assert.notEqual(after.version, before.version)
  assert.equal(await fingerprint(backupPath(core)), oldHash)
  assert.equal(starts, readyBefore + 1)
  assert.equal(manager.isCoreReady(), true)
  assert.ok(
    JSON.parse(await readFile(join(dir, 'core-update.json'), 'utf8')).lastSuccessfulUpdateAt
  )
  await assert.rejects(updater.manualCoreUpgrade(), /already using latest/)
  assert.equal(starts, readyBefore + 1)
  updater.stopCoreUpdates()
  await manager.stopCore()
  await assert.rejects(api.mihomoVersion())
  assert.ok(!(await readFile(dirs.coreLogPath(), 'utf8')).includes(endpoint.secret))
  console.log('Upgrade, deduplication, backup, version and shutdown passed')
  // Exercise the installed helper's real launch and successor cleanup without
  // registering a scheduled task or requesting administrator privileges.
  await copyFile(process.argv[2], core)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const local = server.address().port
  server.close()
  await once(server, 'close')
  await writeFile(
    dirs.mihomoWorkConfigPath(),
    'mode: direct\nlog-level: warning\nmixed-port: ' + local + '\n'
  )
  await manager.startCore()
  const { withMaintenanceCore } = await import('../src/main/core/updater/privilege.ts')
  const signal = new AbortController().signal
  await withMaintenanceCore(
    false,
    signal,
    async (worker) => {
      assert.equal((await worker.get('/version')).data.version, before.version)
      assert.equal(await api.requestMihomoUpgrade(before.version, signal, worker), after.version)
    },
    local
  )
  assert.equal((await api.mihomoVersion()).version, before.version)
  await manager.stopCoreForExit()
  assert.equal(await fingerprint(backupPath(core)), oldHash)
  console.log('Maintenance worker self-update and cleanup passed')
} finally {
  updater.stopCoreUpdates()
  await manager.stopCoreForExit().catch(() => {})
  await stopWindowsSuccessor(core, endpoint.host + ':' + endpoint.port, endpoint.secret)
  if (helperRequest)
    await stopWindowsSuccessor(
      core,
      endpoint.host + ':' + helperRequest.controllerPort,
      helperRequest.secret
    )
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
