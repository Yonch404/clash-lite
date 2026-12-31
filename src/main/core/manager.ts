import { ChildProcess, execFile, spawn } from 'child_process'
import { readFile, rm, writeFile } from 'fs/promises'
import { promisify } from 'util'
import { setTimeout as delay } from 'timers/promises'
import path from 'path'
import os from 'os'
import { existsSync } from 'fs'
import { app, ipcMain } from 'electron'
import type { AxiosInstance } from 'axios'
import { mainWindow, trustedRenderer } from '../window'
import { getAppConfig, getControledMihomoConfig, hasUsableCurrentProfile } from '../config'
import {
  dataDir,
  coreLogPath,
  mihomoCorePath,
  mihomoProfileWorkDir,
  mihomoTestDir,
  mihomoWorkConfigPath,
  mihomoWorkDir
} from '../utils/dirs'
import { startMonitor } from '../resolve/trafficMonitor'
import { ensureRuntimeFiles, safeShowErrorBox } from '../utils/init'
import i18next from '../../shared/i18n'
import { managerLogger } from '../utils/logger'
import { createCappedLogWritableStream } from '../utils/logFile'
import {
  startMihomoTraffic,
  startMihomoMemory,
  stopMihomoConnections,
  stopMihomoTraffic,
  stopMihomoLogs,
  stopMihomoMemory,
  startSubscribedMihomoStreams,
  getAxios,
  requestMihomoUpgrade,
  mihomoVersion
} from './mihomoApi'
import { isNewer, stableVersion } from './updater/version'
import { checkBackup, fingerprint, journal, IncompatibleCore } from './updater/recovery'
import { generateProfile } from './factory'
import {
  ensureTunCorePrivilege,
  getSessionAdminStatus,
  setStopCoreBeforeAdminRestart
} from './permissions'
import { cleanupSocketFile, verifyProcessOwner, waitForCoreReady } from './process'
import {
  getWindowsControllerEndpoint,
  startWindowsElevatedCore,
  stopWindowsElevatedCore,
  type WindowsCoreHelperRequest
} from './windowsElevated'
import {
  getLinuxControllerEndpoint,
  shouldUseLinuxElevatedCoreHelper,
  startLinuxElevatedCore,
  stopLinuxElevatedCore,
  type LinuxCoreHelperRequest
} from './linuxElevated'

// 重新导出权限相关函数
export {
  initAdminStatus,
  getSessionAdminStatus,
  checkAdminPrivileges,
  checkHighPrivilegeCore,
  checkTunCorePrivilege,
  ensureTunCorePrivilege,
  restartAsAdmin,
  showErrorDialog
} from './permissions'

export { getDefaultDevice } from './dns'

const execFilePromise = promisify(execFile)
const unixCtlParam = '-ext-ctl-unix'

// 核心进程状态
let child: ChildProcess | null = null
let retry = 10
let coreLaunchMode: 'local' | 'windows-elevated-task' | 'linux-elevated-helper' | null = null
let coreReady = false
let readySince = 0

export function coreReadySince(): number {
  return readySince
}

let activeConfig: CoreConfig | undefined
let pendingUpgrade: Promise<void> | undefined
let upgradeController: AbortController | undefined
type CoreLifecyclePhase =
  | 'idle'
  | 'starting'
  | 'updating'
  | 'running'
  | 'stopping'
  | 'restarting'
  | 'detached'
  | 'shutting-down'
let coreLifecyclePhase: CoreLifecyclePhase = 'idle'
let coreOperationTail: Promise<void> = Promise.resolve()
let pendingRestart: Promise<void> | null = null
let restartAbortController: AbortController | null = null
let cancelActiveStartup: ((reason: Error) => void) | null = null
let coreGeneration = 0
let coreOperationVersion = 0

function hasCoreProcess(): boolean {
  return Boolean(child && !child.killed && child.exitCode === null && child.signalCode === null)
}

function hasCoreInstance(): boolean {
  return coreLaunchMode !== null || hasCoreProcess()
}

function ensureNotShuttingDown(): void {
  if (coreLifecyclePhase === 'shutting-down') {
    throw new Error('Core startup was cancelled because the application is shutting down')
  }
}

function setCoreLifecyclePhase(phase: CoreLifecyclePhase): void {
  if (coreLifecyclePhase !== 'shutting-down' || phase === 'shutting-down') {
    coreLifecyclePhase = phase
  }
}

function runCoreOperation<T>(operation: () => Promise<T>): Promise<T> {
  const current = coreOperationTail.then(operation, operation)
  coreOperationTail = current.then(
    () => undefined,
    () => undefined
  )
  return current
}

function cancelQueuedCoreWork(reason: Error): void {
  coreGeneration++
  coreOperationVersion++
  restartAbortController?.abort()
  upgradeController?.abort()
  cancelActiveStartup?.(reason)
}

function ensureCurrentCoreOperation(version: number): void {
  ensureNotShuttingDown()
  if (version !== coreOperationVersion) {
    throw new Error('Core operation was superseded by a newer lifecycle request')
  }
}

function ensureCurrentCoreGeneration(generation: number): void {
  ensureNotShuttingDown()
  if (generation !== coreGeneration) {
    throw new Error('Core startup was superseded by a newer lifecycle operation')
  }
}

export function isCoreReady(): boolean {
  return coreReady
}

function setCoreReady(ready: boolean): void {
  if (coreReady === ready) return
  coreReady = ready
  readySince = ready ? Date.now() : 0
  if (ready) {
    ipcMain.emit('core-ready')
    mainWindow?.webContents.send('core-started')
  }
}

export function registerCoreRestartHandler(): void {
  // 监听 restartCore 事件（用于 DNS 状态恢复等场景，避免循环依赖）
  ipcMain.removeAllListeners('restartCore')
  ipcMain.on('restartCore', (event?: Electron.IpcMainEvent) => {
    if (event && !trustedRenderer(event)) return
    void restartCore()
      .then(() => mainWindow?.webContents.send('appConfigUpdated'))
      .catch((error) => managerLogger.warn('Restart failed', error))
  })
}

// 动态生成 IPC 路径
export const getMihomoIpcPath = (): string => {
  if (process.platform === 'win32') {
    const isAdmin = getSessionAdminStatus()
    const sessionId = process.env.SESSIONNAME || process.env.USERNAME || 'default'
    const processId = process.pid

    return isAdmin
      ? `\\\\.\\pipe\\ClashLite\\mihomo-admin-${sessionId}-${processId}`
      : `\\\\.\\pipe\\ClashLite\\mihomo-user-${sessionId}-${processId}`
  }

  const uid = process.getuid?.() || 'unknown'
  const processId = process.pid
  return `/tmp/clash-lite-${uid}-${processId}.sock`
}

// 核心配置接口
interface CoreConfig {
  corePath: string
  workDir: string
  configPath: string
  controllerParam: string
  controllerAddress: string
  controllerSecret?: string
  tunEnabled: boolean
  autoSetDNS: boolean
  cpuPriority: string
  detached: boolean
  useWindowsElevatedTask: boolean
  useLinuxElevatedHelper: boolean
}

// 准备核心配置
async function prepareCore(detached: boolean, skipStop = false): Promise<CoreConfig> {
  await ensureRuntimeFiles()

  const [appConfig, mihomoConfig, profileUsable] = await Promise.all([
    getAppConfig(),
    getControledMihomoConfig(),
    hasUsableCurrentProfile()
  ])

  const { diffWorkDir = false, mihomoCpuPriority = 'PRIORITY_NORMAL' } = appConfig
  const core = 'mihomo'

  const { tun } = mihomoConfig
  const tunEnabled = profileUsable && (tun?.enable ?? true)
  const useWindowsElevatedTask =
    process.platform === 'win32' && tunEnabled && !getSessionAdminStatus()
  const useLinuxElevatedHelper =
    process.platform === 'linux' && tunEnabled && shouldUseLinuxElevatedCoreHelper()

  if (process.platform === 'linux' && tunEnabled && !useLinuxElevatedHelper) {
    const hasTunPrivilege = await ensureTunCorePrivilege({ prompt: true })
    if (!hasTunPrivilege) {
      throw new Error(i18next.t('tun.error.linuxTunPermissionDenied'))
    }
  }

  // 清理旧进程
  const pidPaths = [path.join(dataDir(), 'core.pid')]
  for (const pidPath of pidPaths) {
    if (existsSync(pidPath)) {
      const pid = parseInt(await readFile(pidPath, 'utf-8'), 10)
      try {
        if (await verifyProcessOwner(pid, 'mihomo')) {
          process.kill(pid, 'SIGINT')
        } else if (!Number.isNaN(pid)) {
          managerLogger.info(`PID ${pid} is not owned by mihomo, skipping kill`)
        }
      } catch {
        // ignore
      } finally {
        await rm(pidPath, { force: true })
      }
    }
  }

  // generateProfile 返回实际使用的 current
  const current = await generateProfile()
  await checkProfile(current, core, diffWorkDir)
  if (!skipStop && hasCoreInstance()) {
    await stopCoreInternal(true)
  }
  if (process.platform !== 'win32') {
    await cleanupSocketFile()
  }

  const windowsController =
    process.platform === 'win32' ? await getWindowsControllerEndpoint() : undefined
  const linuxController = useLinuxElevatedHelper ? await getLinuxControllerEndpoint() : undefined
  const controllerParam = windowsController || linuxController ? '-ext-ctl' : unixCtlParam
  const controllerAddress = windowsController
    ? `${windowsController.host}:${windowsController.port}`
    : linuxController
      ? `${linuxController.host}:${linuxController.port}`
      : getMihomoIpcPath()
  const workDir = diffWorkDir ? mihomoProfileWorkDir(current) : mihomoWorkDir()
  const configPath = diffWorkDir ? mihomoWorkConfigPath(current) : mihomoWorkConfigPath('work')

  managerLogger.info(`Using controller: ${controllerAddress}`)

  return {
    corePath: mihomoCorePath(core),
    workDir,
    configPath,
    controllerParam,
    controllerAddress,
    controllerSecret: windowsController?.secret || linuxController?.secret,
    tunEnabled,
    autoSetDNS: false,
    cpuPriority: mihomoCpuPriority,
    detached,
    useWindowsElevatedTask,
    useLinuxElevatedHelper
  }
}

// 启动核心进程
function spawnCoreProcess(config: CoreConfig): ChildProcess {
  const {
    corePath,
    workDir,
    controllerParam,
    controllerAddress,
    controllerSecret,
    cpuPriority,
    detached
  } = config

  const args = ['-d', workDir, controllerParam, controllerAddress]
  if (controllerSecret) {
    args.push('-secret', controllerSecret)
  }

  const proc = spawn(corePath, args, {
    detached,
    stdio: detached ? 'ignore' : undefined
  })

  if (process.platform === 'win32' && proc.pid) {
    os.setPriority(
      proc.pid,
      os.constants.priority[cpuPriority as keyof typeof os.constants.priority]
    )
  }

  if (!detached) {
    const stdout = createCappedLogWritableStream(coreLogPath)
    const stderr = createCappedLogWritableStream(coreLogPath)
    proc.stdout?.pipe(stdout)
    proc.stderr?.pipe(stderr)
  }

  return proc
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function getTunInet4Addresses(tun: Partial<IMihomoTunConfig>): string[] {
  const value = (tun as { 'inet4-address'?: unknown })['inet4-address']

  if (Array.isArray(value)) {
    return value
      .filter((address): address is string => typeof address === 'string')
      .map((address) => address.split('/')[0])
      .filter(Boolean)
  }

  if (typeof value === 'string') {
    return [value.split('/')[0]].filter(Boolean)
  }

  return []
}

function getTunDevice(tun: Partial<IMihomoTunConfig>): string {
  return tun.device || 'Mihomo'
}

async function hasWindowsTunNetworkState(tun: Partial<IMihomoTunConfig>): Promise<boolean> {
  const address = getTunInet4Addresses(tun)[0]
  const device = getTunDevice(tun)
  const shouldHaveRoute = tun['auto-route'] === true
  if (!address) return false

  try {
    const { stdout } = await execFilePromise(
      'netsh.exe',
      ['interface', 'ipv4', 'show', 'addresses', `name=${device}`],
      { encoding: 'utf8', windowsHide: true }
    )
    if (!String(stdout).includes(address)) return false
  } catch (error) {
    managerLogger.warn('Failed to query Windows TUN address with netsh:', error)
    return false
  }

  if (!shouldHaveRoute) return true

  try {
    const { stdout } = await execFilePromise('route.exe', ['print'], {
      encoding: 'utf8',
      windowsHide: true
    })
    return String(stdout)
      .split(/\r?\n/u)
      .some((line) => {
        const ips = line.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu) || []
        return ips.length >= 4 && ips[ips.length - 1] === address
      })
  } catch (error) {
    managerLogger.warn('Failed to query Windows TUN route table:', error)
    return false
  }
}

async function execLinuxIp(args: string[]): Promise<string> {
  const candidates = ['ip', '/usr/sbin/ip', '/sbin/ip', '/usr/bin/ip', '/bin/ip']
  let lastError: unknown

  for (const candidate of candidates) {
    try {
      const { stdout } = await execFilePromise(candidate, args, {
        encoding: 'utf8',
        windowsHide: true
      })
      return String(stdout)
    } catch (error) {
      lastError = error
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
  }

  throw lastError
}

function hasLinuxTunAddress(output: string, addresses: string[]): boolean {
  if (addresses.length === 0) {
    return /\binet\s+(?:\d{1,3}\.){3}\d{1,3}\//u.test(output)
  }

  return addresses.some(
    (address) => output.includes(` ${address}/`) || output.includes(` ${address} `)
  )
}

function isLinuxTunRouteLine(line: string, device: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false

  if (/^(broadcast|local|blackhole|unreachable|prohibit|throw)\b/u.test(trimmed)) {
    return false
  }

  if (trimmed.includes(' proto kernel ') && trimmed.includes(' scope link ')) {
    return false
  }

  return new RegExp(`\\bdev\\s+${escapeRegExp(device)}(?:\\s|$)`, 'u').test(trimmed)
}

function getLinuxTunRouteTables(routeOutput: string, device: string): string[] {
  return routeOutput
    .split(/\r?\n/u)
    .filter((line) => isLinuxTunRouteLine(line, device))
    .map((line) => line.match(/\btable\s+(\S+)/u)?.[1] || 'main')
}

function hasLinuxTunRouteRule(ruleOutput: string, table: string): boolean {
  return new RegExp(`\\blookup\\s+${escapeRegExp(table)}(?:\\s|$)`, 'u').test(ruleOutput)
}

async function hasLinuxTunNetworkState(tun: Partial<IMihomoTunConfig>): Promise<boolean> {
  const addresses = getTunInet4Addresses(tun)
  const device = getTunDevice(tun)
  const shouldHaveRoute = tun['auto-route'] === true

  try {
    const addressOutput = await execLinuxIp(['-o', '-4', 'addr', 'show', 'dev', device])
    if (!hasLinuxTunAddress(addressOutput, addresses)) return false
  } catch (error) {
    managerLogger.warn('Failed to query Linux TUN address with ip:', error)
    return false
  }

  if (!shouldHaveRoute) return true

  try {
    const routeOutput = await execLinuxIp(['-4', 'route', 'show', 'table', 'all'])
    const routeTables = getLinuxTunRouteTables(routeOutput, device)
    if (routeTables.length === 0) return false

    const customRouteTables = routeTables.filter(
      (table) => !['default', 'local', 'main'].includes(table)
    )
    if (customRouteTables.length === 0) return true

    const ruleOutput = await execLinuxIp(['-4', 'rule', 'show'])
    return customRouteTables.some((table) => hasLinuxTunRouteRule(ruleOutput, table))
  } catch (error) {
    managerLogger.warn('Failed to query Linux route table with ip:', error)
    return false
  }
}

async function isWindowsTunReady(): Promise<boolean> {
  try {
    const instance = await getAxios()
    const config = (await instance.get('/configs')) as Partial<IMihomoConfig>
    const tun = config.tun
    if (!tun?.enable) return false

    return await hasWindowsTunNetworkState(tun)
  } catch (error) {
    managerLogger.warn('Failed to query Windows TUN runtime status:', error)
    return false
  }
}

async function isLinuxTunReady(): Promise<boolean> {
  try {
    const instance = await getAxios()
    const config = (await instance.get('/configs')) as Partial<IMihomoConfig>
    const tun = config.tun
    if (!tun?.enable) return false

    return await hasLinuxTunNetworkState(tun)
  } catch (error) {
    managerLogger.warn('Failed to query Linux TUN runtime status:', error)
    return false
  }
}

async function waitForWindowsTunReady(maxRetries = 10): Promise<boolean> {
  for (let i = 0; i < maxRetries; i++) {
    if (await isWindowsTunReady()) return true
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return false
}

async function waitForLinuxTunReady(maxRetries = 10): Promise<boolean> {
  for (let i = 0; i < maxRetries; i++) {
    if (await isLinuxTunReady()) return true
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return false
}

async function forceReloadRuntimeConfig(configPath: string): Promise<void> {
  const instance = await getAxios()
  await instance.put('/configs?force=true', { path: configPath })
}

async function ensureWindowsTunReady(config: CoreConfig): Promise<void> {
  if (process.platform !== 'win32' || !config.tunEnabled) return

  if (await waitForWindowsTunReady()) return

  managerLogger.warn(
    'Windows TUN did not become ready after core API startup, forcing runtime config reload'
  )

  try {
    await forceReloadRuntimeConfig(config.configPath)
  } catch (error) {
    managerLogger.warn('Failed to force reload runtime config for Windows TUN:', error)
  }

  if (await waitForWindowsTunReady(15)) return

  throw new Error(i18next.t('tun.error.tunPermissionDenied'))
}

async function ensureLinuxTunReady(config: CoreConfig): Promise<void> {
  if (process.platform !== 'linux' || !config.tunEnabled) return

  if (await waitForLinuxTunReady()) return

  managerLogger.warn(
    'Linux TUN did not become ready after core API startup, forcing runtime config reload'
  )

  try {
    await forceReloadRuntimeConfig(config.configPath)
  } catch (error) {
    managerLogger.warn('Failed to force reload runtime config for Linux TUN:', error)
  }

  if (await waitForLinuxTunReady(15)) return

  throw new Error(i18next.t('tun.error.linuxTunPermissionDenied'))
}

async function startMihomoRuntimeServices(config: CoreConfig, generation: number): Promise<void> {
  await waitForCoreReady({ maxRetries: 100, retryIntervalMs: 100, throwOnFailure: true })
  ensureCurrentCoreGeneration(generation)
  await getAxios(true)
  ensureCurrentCoreGeneration(generation)
  await ensureWindowsTunReady(config)
  ensureCurrentCoreGeneration(generation)
  await ensureLinuxTunReady(config)
  ensureCurrentCoreGeneration(generation)
  await startMihomoTraffic()
  ensureCurrentCoreGeneration(generation)
  await startMihomoMemory()
  ensureCurrentCoreGeneration(generation)
  await startSubscribedMihomoStreams()
  ensureCurrentCoreGeneration(generation)
  retry = 10
  activeConfig = config
  setCoreReady(true)
}

function createTimedProviderReadyPromise(generation: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => {
      if (generation === coreGeneration && coreLifecyclePhase !== 'shutting-down') {
        mainWindow?.webContents.send('groupsUpdated')
      }
      resolve()
    }, 2000)
  })
}

// 设置核心进程事件监听
function setupCoreListeners(
  proc: ChildProcess,
  config: CoreConfig,
  generation: number,
  resolve: (value: Promise<void>[]) => void,
  reject: (reason: unknown) => void
): void {
  let startupSettled = false
  let skipAutoRestart = false
  let startupTask: Promise<void> | null = null

  const resolveStartup = (value: Promise<void>[]): void => {
    if (startupSettled) return
    startupSettled = true
    if (cancelActiveStartup === cancelStartup) cancelActiveStartup = null
    resolve(value)
  }

  const rejectStartup = (reason: unknown, preventAutoRestart = false): void => {
    if (preventAutoRestart) {
      skipAutoRestart = true
    }
    if (startupSettled) return
    startupSettled = true
    if (cancelActiveStartup === cancelStartup) cancelActiveStartup = null
    reject(reason)
  }

  const cancelStartup = (reason: Error): void => {
    rejectStartup(reason, true)
  }
  cancelActiveStartup = cancelStartup

  const createProviderReadyPromise = (): Promise<void> => {
    return new Promise((innerResolve) => {
      let settled = false

      function cleanup(): void {
        clearTimeout(timeoutId)
        proc.stdout?.off('data', onOutput)
        proc.stderr?.off('data', onOutput)
      }
      function finish(): void {
        if (settled) return
        settled = true
        cleanup()
        if (generation === coreGeneration && coreLifecyclePhase !== 'shutting-down') {
          mainWindow?.webContents.send('groupsUpdated')
        }
        innerResolve()
      }
      function onOutput(innerData: Buffer): void {
        if (
          innerData.toString().toLowerCase().includes('start initial compatible provider default')
        ) {
          finish()
        }
      }

      const timeoutId = setTimeout(finish, 2000)
      proc.stdout?.on('data', onOutput)
      proc.stderr?.on('data', onOutput)
    })
  }

  const startRuntimeServices = (): void => {
    if (startupTask) return

    startupTask = (async () => {
      await startMihomoRuntimeServices(config, generation)
      resolveStartup([createProviderReadyPromise()])
    })()

    startupTask.catch((error) => {
      rejectStartup(error)
    })
  }

  const handleCoreOutput = async (data: Buffer): Promise<void> => {
    const str = data.toString()

    // TUN 权限错误
    if (str.includes('configure tun interface: operation not permitted')) {
      mainWindow?.webContents.send('controledMihomoConfigUpdated')
      ipcMain.emit('updateTrayMenu')
      rejectStartup(
        process.platform === 'linux'
          ? i18next.t('tun.error.linuxTunPermissionDenied')
          : i18next.t('tun.error.tunPermissionDenied'),
        true
      )
      return
    }

    // 控制器监听错误
    const isControllerError =
      (process.platform !== 'win32' && str.includes('External controller unix listen error')) ||
      (process.platform === 'win32' && str.includes('External controller listen error'))

    if (isControllerError) {
      managerLogger.error('External controller listen error detected:', str)

      if (process.platform === 'win32') {
        managerLogger.info('Attempting Windows pipe cleanup and retry...')
        try {
          await stopWindowsElevatedCore()
          await new Promise((r) => setTimeout(r, 2000))
        } catch (cleanupError) {
          managerLogger.error('Windows elevated core cleanup failed:', cleanupError)
        }
      }

      rejectStartup(i18next.t('mihomo.error.externalControllerListenError'), true)
      return
    }

    // API 就绪
    const isApiReady =
      (process.platform !== 'win32' && str.includes('RESTful API unix listening at')) ||
      (process.platform === 'win32' && str.includes('RESTful API pipe listening at'))

    if (isApiReady) {
      startRuntimeServices()
    }
  }

  proc.on('close', async (code, signal) => {
    managerLogger.info(`Core closed, code: ${code}, signal: ${signal}`)
    const wasCurrentGeneration = generation === coreGeneration

    if (child === proc) {
      child = null
      coreLaunchMode = null
    }
    if (wasCurrentGeneration) {
      coreGeneration++
      setCoreReady(false)
    }

    if (!startupSettled) {
      rejectStartup(
        `${i18next.t('mihomo.error.coreStartFailed')}: ${code ?? signal ?? 'unknown'}`,
        true
      )
      return
    }

    if (
      skipAutoRestart ||
      !wasCurrentGeneration ||
      !['starting', 'running'].includes(coreLifecyclePhase)
    ) {
      return
    }

    if (retry > 0) {
      managerLogger.info('Try Restart Core')
      retry--
      void restartCore(true).catch((error) => {
        void managerLogger.error('Automatic core restart failed', error)
      })
    } else {
      void stopCore().catch((error) => {
        void managerLogger.error('Failed to stop core after retry exhaustion', error)
      })
    }
  })

  proc.stdout?.on('data', handleCoreOutput)
  proc.stderr?.on('data', handleCoreOutput)
  startRuntimeServices()
}

async function startCoreInternal(
  detached = false,
  skipStop = false,
  operationVersion = coreOperationVersion
): Promise<Promise<void>[]> {
  ensureCurrentCoreOperation(operationVersion)
  const config = await prepareCore(detached, skipStop)
  ensureCurrentCoreOperation(operationVersion)
  const generation = ++coreGeneration

  if (config.useWindowsElevatedTask) {
    const [controllerHost, controllerPort] = config.controllerAddress.split(':')
    const request: WindowsCoreHelperRequest = {
      workDir: config.workDir,
      controllerHost,
      controllerPort: Number(controllerPort),
      secret: config.controllerSecret || '',
      logPath: coreLogPath(),
      cpuPriority: config.cpuPriority,
      createdAt: Date.now()
    }

    await startWindowsElevatedCore(request)
    ensureCurrentCoreOperation(operationVersion)
    ensureCurrentCoreGeneration(generation)
    coreLaunchMode = 'windows-elevated-task'
    child = null
    await startMihomoRuntimeServices(config, generation)
    return [createTimedProviderReadyPromise(generation)]
  }

  if (config.useLinuxElevatedHelper) {
    const [controllerHost, controllerPort] = config.controllerAddress.split(':')
    const request: LinuxCoreHelperRequest = {
      workDir: config.workDir,
      controllerHost,
      controllerPort: Number(controllerPort),
      secret: config.controllerSecret || '',
      logPath: coreLogPath(),
      createdAt: Date.now()
    }

    await startLinuxElevatedCore(request)
    ensureCurrentCoreOperation(operationVersion)
    ensureCurrentCoreGeneration(generation)
    coreLaunchMode = 'linux-elevated-helper'
    child = null
    await startMihomoRuntimeServices(config, generation)
    return [createTimedProviderReadyPromise(generation)]
  }

  if (process.platform === 'win32') {
    await stopWindowsElevatedCore()
  }
  ensureCurrentCoreOperation(operationVersion)
  ensureCurrentCoreGeneration(generation)

  const proc = spawnCoreProcess(config)
  child = proc
  coreLaunchMode = 'local'

  if (detached) {
    managerLogger.info(
      `Core process detached successfully on ${process.platform}, PID: ${proc.pid}`
    )
    proc.unref()
    return [new Promise(() => {})]
  }

  const readiness = await new Promise<Promise<void>[]>((resolve, reject) => {
    setupCoreListeners(proc, config, generation, resolve, reject)
  })
  ensureCurrentCoreGeneration(generation)
  if (child !== proc || !hasCoreProcess()) {
    throw new Error('Core exited before startup completed')
  }
  return readiness
}

export function startCore(detached = false, skipStop = false): Promise<Promise<void>[]> {
  ensureNotShuttingDown()
  const operationVersion = coreOperationVersion
  return runCoreOperation(async () => {
    ensureCurrentCoreOperation(operationVersion)
    setCoreLifecyclePhase('starting')
    try {
      const readiness = await startCoreInternal(detached, skipStop, operationVersion)
      setCoreLifecyclePhase(detached ? 'detached' : 'running')
      return readiness
    } catch (error) {
      await stopCoreInternal(true)
      setCoreLifecyclePhase('idle')
      throw error
    }
  })
}

async function stopCoreProcessAndStreams(cancelStartup = true): Promise<void> {
  coreGeneration++
  setCoreReady(false)
  const config = activeConfig
  activeConfig = undefined

  if (cancelStartup) {
    cancelActiveStartup?.(new Error('Core startup was cancelled by a stop request'))
    cancelActiveStartup = null
  }

  if (coreLaunchMode === 'windows-elevated-task') {
    await stopWindowsElevatedCore()
  } else if (coreLaunchMode === 'linux-elevated-helper') {
    await stopLinuxElevatedCore()
  } else if (child) {
    child.removeAllListeners()
    if (process.platform === 'win32' && child.exitCode !== null && config?.controllerSecret) {
      const { stopWindowsSuccessor } = await import('./updater/windowsProcess')
      await stopWindowsSuccessor(config.corePath, config.controllerAddress, config.controllerSecret)
    } else {
      child.kill('SIGINT')
    }
    child = null
  }
  coreLaunchMode = null

  stopMihomoTraffic()
  stopMihomoConnections()
  stopMihomoLogs()
  stopMihomoMemory()
}

async function cleanupStoppedCoreResources(): Promise<void> {
  try {
    await getAxios(true)
  } catch (error) {
    managerLogger.warn('Failed to refresh axios instance:', error)
  }

  if (process.platform !== 'win32') {
    await cleanupSocketFile()
  }
}

async function stopCoreInternal(force = false, cancelStartup = true): Promise<void> {
  void force
  await stopCoreProcessAndStreams(cancelStartup)
  await cleanupStoppedCoreResources()
}

export function stopCore(force = false): Promise<void> {
  cancelQueuedCoreWork(new Error('Core operation was cancelled by a stop request'))
  return runCoreOperation(async () => {
    ensureNotShuttingDown()
    setCoreLifecyclePhase('stopping')
    try {
      await stopCoreInternal(force)
    } finally {
      setCoreLifecyclePhase('idle')
    }
  })
}

export async function stopCoreForExit(): Promise<void> {
  setCoreLifecyclePhase('shutting-down')
  cancelQueuedCoreWork(new Error('Core startup was cancelled because the application is exiting'))
  await stopCoreInternal(true)
}

setStopCoreBeforeAdminRestart(stopCore)

export function restartCore(forceStop = false): Promise<void> {
  ensureNotShuttingDown()
  if (pendingUpgrade && !forceStop) return pendingUpgrade
  if (pendingRestart) return pendingRestart

  const maxRetries = 3
  const operationVersion = coreOperationVersion
  const controller = new AbortController()
  restartAbortController = controller

  const operation = runCoreOperation(async () => {
    setCoreLifecyclePhase('restarting')

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      ensureCurrentCoreOperation(operationVersion)
      if (controller.signal.aborted) {
        throw new Error('Core restart was cancelled')
      }

      try {
        await stopCoreInternal(forceStop || attempt > 1)
        ensureCurrentCoreOperation(operationVersion)
        await startCoreInternal(false, true, operationVersion)
        setCoreLifecyclePhase('running')
        return
      } catch (error) {
        await stopCoreInternal(true)
        if (
          attempt >= maxRetries ||
          controller.signal.aborted ||
          coreLifecyclePhase === 'shutting-down'
        ) {
          throw error
        }

        managerLogger.error(`restart core failed (attempt ${attempt}/${maxRetries})`, error)
        await delay(1000 * attempt, undefined, { signal: controller.signal })
      }
    }

    throw new Error('Core restart attempts exhausted')
  }).finally(() => {
    if (restartAbortController === controller) restartAbortController = null
    if (pendingRestart === operation) pendingRestart = null
    if (coreLifecyclePhase === 'restarting') setCoreLifecyclePhase('idle')
  })

  pendingRestart = operation
  return operation
}

export function canUpgradeCore(): boolean {
  return coreReady && coreLifecyclePhase === 'running' && !pendingRestart && !pendingUpgrade
}

async function awaitChangedVersion(
  previous: string,
  signal: AbortSignal,
  worker?: AxiosInstance
): Promise<string> {
  const deadline = Date.now() + 15000
  do {
    await delay(250, undefined, { signal })
    try {
      const options = { timeout: 1000, signal }
      const { version } = worker
        ? (await worker.get<IMihomoVersion>('/version', options)).data
        : await (await getAxios()).get<never, IMihomoVersion>('/version', options)
      if (version && version !== previous) return version
    } catch {
      // The control socket goes away while Mihomo replaces its process.
    }
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for the updated Mihomo controller')
}

async function upgradeRunningCore(
  config: CoreConfig,
  operation: number,
  signal: AbortSignal,
  target: string,
  manual: boolean
): Promise<void> {
  const { canReplaceCore, withMaintenanceCore, restoreCore } = await import('./updater/privilege')
  const { version } = await mihomoVersion()
  if (!isNewer(target, version)) throw new Error('already using latest version')
  const file = config.corePath
  const record = journal(dataDir())
  if (await record.read()) throw new Error('Previous core update requires recovery')
  const hash = await fingerprint(file)
  const needsHelper = coreLaunchMode === 'local' && !(await canReplaceCore())
  const current = (): void => ensureCurrentCoreOperation(operation)
  const run = async (worker?: AxiosInstance): Promise<string> => {
    current()
    try {
      await requestMihomoUpgrade(signal, worker)
    } catch (error) {
      current()
      const message = (error as { response?: { data?: { message?: string } } })?.response?.data
        ?.message
      if (message) throw new Error(message)
      if (error && typeof error === 'object' && 'message' in error && !('code' in error))
        throw error
      // A broken transport may still mean that the executable has already changed.
      return await awaitChangedVersion(version, signal, worker).catch(() => {
        throw error
      })
    }
    return awaitChangedVersion(version, signal, worker)
  }
  current()
  await record.write({ version, hash, target })
  try {
    const changed = needsHelper ? await withMaintenanceCore(manual, signal, run) : await run()
    current()
    if (stableVersion(changed) !== target) throw new Error('Unexpected Mihomo release ' + changed)
    await checkBackup(file, hash)
    await checkProfileConfig(config.configPath)
    current()
    if (shouldUseLinuxElevatedCoreHelper()) {
      const { linuxCoreMaintenance } = await import('./linuxElevated')
      await linuxCoreMaintenance('capabilities')
    }
    current()
    if (needsHelper) {
      await stopCoreInternal(true)
      await startCoreInternal(false, true, operation)
    } else {
      setCoreReady(false)
      stopMihomoTraffic()
      stopMihomoConnections()
      stopMihomoLogs()
      stopMihomoMemory()
      await startMihomoRuntimeServices(config, coreGeneration)
    }
    if ((await mihomoVersion()).version !== changed) throw new Error('Updated core did not start')
    current()
    mainWindow?.webContents.send('groupsUpdated')
  } catch (error) {
    current()
    const unchanged = (await fingerprint(file).catch(() => null)) === hash
    if (unchanged && (await mihomoVersion().catch(() => null))?.version === version) {
      await record.clear()
      throw error
    }
    current()
    if (!unchanged) await checkBackup(file, hash)
    current()
    await stopCoreInternal(true)
    current()
    if (!unchanged) await restoreCore(hash)
    current()
    await startCoreInternal(false, true, operation)
    if ((await mihomoVersion()).version !== version)
      throw new Error('Failed to recover previous core')
    await record.clear()
    if (!unchanged) throw new IncompatibleCore('Rolled back Mihomo: ' + String(error))
    throw error
  }
  await record.clear()
}

// A power loss can occur between the Windows rename and replacement. Recover
// before the first -t invocation. A different packaged core must never be rolled back.
export async function recoverInterruptedUpgrade(): Promise<void> {
  const record = journal(dataDir())
  const transaction = await record.read()
  if (!transaction) return
  const file = mihomoCorePath('mihomo')
  if ((await fingerprint(file).catch(() => null)) !== transaction.hash) {
    const installed = await execFilePromise(file, ['-v'], { timeout: 5000, windowsHide: true })
      .then(({ stdout }) => stdout.match(/Mihomo (v[\d.]+)/iu)?.[1])
      .catch(() => undefined)
    if (!installed || installed === transaction.target) {
      const { restoreCore } = await import('./updater/privilege')
      await restoreCore(transaction.hash)
    }
  }
  await record.clear()
}

export function upgradeCore(target: string, manual: boolean): Promise<void> {
  ensureNotShuttingDown()
  if (pendingUpgrade) return pendingUpgrade
  const operation = coreOperationVersion
  const controller = new AbortController()
  upgradeController = controller
  const pending = runCoreOperation(async () => {
    ensureCurrentCoreOperation(operation)
    if (!activeConfig || !coreReady || coreLifecyclePhase !== 'running') {
      throw new Error('Mihomo is not running')
    }
    setCoreLifecyclePhase('updating')
    try {
      await upgradeRunningCore(activeConfig, operation, controller.signal, target, manual)
    } finally {
      setCoreLifecyclePhase(coreReady ? 'running' : 'idle')
    }
  }).finally(() => {
    if (pendingUpgrade === pending) pendingUpgrade = undefined
    if (upgradeController === controller) upgradeController = undefined
  })
  pendingUpgrade = pending
  return pending
}

// 保持核心运行
export async function keepCoreAlive(): Promise<boolean> {
  try {
    await startCore(true)
    if (child?.pid) {
      await writeFile(path.join(dataDir(), 'core.pid'), child.pid.toString())
      managerLogger.info(`Core started in lightweight mode with PID: ${child.pid}`)
    }
    return Boolean(child?.pid)
  } catch (e) {
    safeShowErrorBox('mihomo.error.coreStartFailed', `${e}`)
    return false
  }
}

// 退出但保持核心运行
export async function quitWithoutCore(): Promise<void> {
  managerLogger.info(`Starting lightweight mode on platform: ${process.platform}`)
  if (!(await keepCoreAlive())) return

  await startMonitor(true)
  managerLogger.info('Exiting main process, core will continue running in background')
  app.exit()
}

// 检查配置文件
async function checkProfile(
  current: string | undefined,
  core: string = 'mihomo',
  diffWorkDir: boolean = false
): Promise<void> {
  await checkProfileConfig(
    diffWorkDir ? mihomoWorkConfigPath(current) : mihomoWorkConfigPath('work'),
    core
  )
}

export async function checkProfileConfig(
  configPath: string,
  core: string = 'mihomo'
): Promise<void> {
  const corePath = mihomoCorePath(core)

  try {
    await execFilePromise(corePath, ['-t', '-f', configPath, '-d', mihomoTestDir()])
  } catch (error) {
    managerLogger.error('Profile check failed', error)

    if (error instanceof Error && 'stdout' in error) {
      const { stdout, stderr } = error as { stdout: string; stderr?: string }
      managerLogger.info('Profile check stdout', stdout)
      managerLogger.info('Profile check stderr', stderr)

      const errorLines = stdout
        .split('\n')
        .filter((line) => line.includes('level=error') || line.includes('error'))
        .map((line) => {
          if (line.includes('level=error')) {
            return line.split('level=error')[1]?.trim() || line
          }
          return line.trim()
        })
        .filter((line) => line.length > 0)

      if (errorLines.length === 0) {
        const allLines = stdout.split('\n').filter((line) => line.trim().length > 0)
        throw new Error(`${i18next.t('mihomo.error.profileCheckFailed')}:\n${allLines.join('\n')}`)
      } else {
        throw new Error(
          `${i18next.t('mihomo.error.profileCheckFailed')}:\n${errorLines.join('\n')}`
        )
      }
    } else {
      throw new Error(`${i18next.t('mihomo.error.profileCheckFailed')}: ${error}`)
    }
  }
}
