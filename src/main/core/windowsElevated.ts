import { ChildProcess, execFile, spawn } from 'child_process'
import { randomBytes } from 'crypto'
import { existsSync, watch } from 'fs'
import { mkdir, readFile, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import { app, dialog } from 'electron'
import i18next from 'i18next'
import {
  dataDir,
  mihomoCorePath,
  mihomoCoreDir,
  mihomoWorkDir,
  coreLogPath,
  exePath,
  windowsControllerSecretPath,
  windowsCoreHelperPidPath,
  windowsCoreHelperRequestPath
} from '../utils/dirs'
import { createCappedLogWritableStream } from '../utils/logFile'
import { managerLogger } from '../utils/logger'
import { stopWindowsSuccessor } from './updater/windowsProcess'
import { clearInterruptedDownload, restoreBackup, fingerprint } from './updater/recovery'
import { checkAdminPrivileges } from './admin'

const execFilePromise = promisify(execFile)

const WINDOWS_CORE_TASK_NAME = 'ClashLiteCore'
const WINDOWS_CONTROLLER_HOST = '127.0.0.1'
const WINDOWS_CONTROLLER_PORT = 19090
const CORE_HELPER_ARG = '--clash-lite-core-helper'

export interface WindowsCoreHelperRequest {
  maintenance?: boolean
  proxyPort?: number
  cleanup?: boolean
  restoreHash?: string
  workDir: string
  controllerHost: string
  controllerPort: number
  secret: string
  cpuPriority: string
  createdAt: number
}

export interface WindowsControllerEndpoint {
  host: string
  port: number
  secret: string
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''")
}

function getPowerShellCandidates(): string[] {
  const candidates: string[] = []
  const systemRoot = process.env.SystemRoot || process.env.WINDIR

  if (systemRoot) {
    candidates.push(
      path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    )
  }

  candidates.push('powershell.exe', 'pwsh.exe')
  return candidates
}

function quoteWindowsArgument(value: string): string {
  if (!/[\s"]/u.test(value)) return value

  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/g, '$&$&')}"`
}

function getTaskWorkingDirectory(): string {
  return process.defaultApp ? app.getAppPath() : path.dirname(exePath())
}

function getHelperTaskArguments(): string {
  // Never persist incoming deep links or incidental CLI flags in a privileged task.
  return process.defaultApp
    ? quoteWindowsArgument(app.getAppPath()) + ' ' + CORE_HELPER_ARG
    : CORE_HELPER_ARG
}

function getTaskXml(): string {
  const helperArguments = getHelperTaskArguments()
  const workingDirectory = getTaskWorkingDirectory()

  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Runs the Clash Lite Mihomo core with elevated privileges for TUN mode.</Description>
  </RegistrationInfo>
  <Triggers />
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>StopExisting</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>3</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${escapeXml(exePath())}</Command>
      <Arguments>${escapeXml(helperArguments)}</Arguments>
      <WorkingDirectory>${escapeXml(workingDirectory)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`
}

export function isWindowsCoreHelperProcess(): boolean {
  return process.platform === 'win32' && process.argv.includes(CORE_HELPER_ARG)
}

export function getWindowsControllerAddress(): string {
  return `${WINDOWS_CONTROLLER_HOST}:${WINDOWS_CONTROLLER_PORT}`
}

export async function getWindowsControllerSecret(): Promise<string> {
  const secretPath = windowsControllerSecretPath()

  try {
    if (existsSync(secretPath)) {
      const secret = (await readFile(secretPath, 'utf8')).trim()
      if (secret) return secret
    }
  } catch (error) {
    managerLogger.warn('Failed to read Windows controller secret, regenerating', error)
  }

  const secret = randomBytes(32).toString('hex')
  await mkdir(path.dirname(secretPath), { recursive: true })
  await writeFile(secretPath, secret, 'utf8')
  return secret
}

export async function getWindowsControllerEndpoint(): Promise<WindowsControllerEndpoint> {
  return {
    host: WINDOWS_CONTROLLER_HOST,
    port: WINDOWS_CONTROLLER_PORT,
    secret: await getWindowsControllerSecret()
  }
}

async function queryTaskXml(): Promise<string | null> {
  try {
    const { stdout } = await execFilePromise(
      'schtasks.exe',
      ['/query', '/tn', WINDOWS_CORE_TASK_NAME, '/xml'],
      { encoding: 'utf8', windowsHide: true }
    )
    return stdout
  } catch {
    return null
  }
}

export async function isTaskCurrent(): Promise<boolean> {
  const taskXml = await queryTaskXml()
  if (!taskXml) return false

  return (
    taskXml.includes(`<Command>${escapeXml(exePath())}</Command>`) &&
    taskXml.includes(`<Arguments>${escapeXml(getHelperTaskArguments())}</Arguments>`) &&
    taskXml.includes(`<WorkingDirectory>${escapeXml(getTaskWorkingDirectory())}</WorkingDirectory>`)
  )
}

async function createTaskElevated(taskFilePath: string): Promise<void> {
  const argumentList = `/create /tn "${WINDOWS_CORE_TASK_NAME}" /xml "${taskFilePath}" /f`
  const command =
    `$arguments = '${escapePowerShellSingleQuoted(argumentList)}'; ` +
    `Start-Process -FilePath "$env:SystemRoot\\System32\\schtasks.exe" ` +
    `-ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait`

  let lastError: unknown = null

  for (const powershellPath of getPowerShellCandidates()) {
    if (path.isAbsolute(powershellPath) && !existsSync(powershellPath)) continue

    try {
      await execFilePromise(
        powershellPath,
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
        {
          windowsHide: true
        }
      )
      return
    } catch (error) {
      lastError = error
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
  }

  managerLogger.warn('PowerShell is unavailable, trying direct scheduled task creation', lastError)
  await execFilePromise(
    'schtasks.exe',
    ['/create', '/tn', WINDOWS_CORE_TASK_NAME, '/xml', taskFilePath, '/f'],
    {
      windowsHide: true
    }
  )
}

async function installTask(maintenance: boolean): Promise<void> {
  await mkdir(dataDir(), { recursive: true })
  const taskFilePath = path.join(dataDir(), 'windows-core-task.xml')
  await writeFile(taskFilePath, Buffer.from(`\ufeff${getTaskXml()}`, 'utf16le'))

  const isAdmin = await checkAdminPrivileges()
  if (isAdmin) {
    await execFilePromise(
      'schtasks.exe',
      ['/create', '/tn', WINDOWS_CORE_TASK_NAME, '/xml', taskFilePath, '/f'],
      {
        windowsHide: true
      }
    )
    return
  }

  const choice = dialog.showMessageBoxSync({
    type: 'info',
    title: i18next.t(maintenance ? 'mihomo.authorizeTitle' : 'tun.permissions.serviceTitle'),
    message: i18next.t(maintenance ? 'mihomo.authorizeMessage' : 'tun.permissions.serviceMessage'),
    buttons: [i18next.t('common.confirm'), i18next.t('common.cancel')],
    defaultId: 0,
    cancelId: 1
  })

  if (choice !== 0) {
    throw new Error(i18next.t('tun.permissions.failed'))
  }

  await createTaskElevated(taskFilePath)
}

export async function ensureWindowsElevatedCoreTask(maintenance = false): Promise<void> {
  if (process.platform !== 'win32') return
  if (await isTaskCurrent()) return

  await installTask(maintenance)

  if (!(await isTaskCurrent())) {
    throw new Error(i18next.t('tun.permissions.failed'))
  }
}

export async function writeWindowsCoreHelperRequest(
  request: WindowsCoreHelperRequest
): Promise<void> {
  await mkdir(dataDir(), { recursive: true })
  await writeFile(windowsCoreHelperRequestPath(), JSON.stringify(request, null, 2), 'utf8')
}

export async function startWindowsElevatedCore(request: WindowsCoreHelperRequest): Promise<void> {
  if (request.maintenance) {
    if (!(await isTaskCurrent())) throw new Error('Windows maintenance task unavailable')
  } else await ensureWindowsElevatedCoreTask()
  await stopWindowsElevatedCore()
  await new Promise((resolve) => setTimeout(resolve, 500))
  await writeWindowsCoreHelperRequest({ ...request, createdAt: Date.now() })

  await managerLogger.info(
    `Starting Windows elevated core task ${WINDOWS_CORE_TASK_NAME} with helper args: ${getHelperTaskArguments()}, cwd: ${getTaskWorkingDirectory()}`
  )

  await execFilePromise('schtasks.exe', ['/run', '/tn', WINDOWS_CORE_TASK_NAME], {
    windowsHide: true
  })
}

export async function restoreWindowsCore(hash?: string): Promise<void> {
  if (!(await isTaskCurrent())) throw new Error('Windows core helper unavailable')
  const request = { cleanup: !hash, restoreHash: hash, createdAt: Date.now() }
  await writeFile(windowsCoreHelperRequestPath(), JSON.stringify(request), 'utf8')
  await execFilePromise('schtasks.exe', ['/run', '/tn', WINDOWS_CORE_TASK_NAME], {
    windowsHide: true
  })
  for (let n = 0; n < 80; n++) {
    await new Promise((resolve) => setTimeout(resolve, 125))
    if (!hash) {
      if (!existsSync(path.join(mihomoCoreDir(), 'meta-update'))) return
    } else if ((await fingerprint(mihomoCorePath('mihomo')).catch(() => '')) === hash) return
  }
  throw new Error('Windows core recovery timed out')
}

export async function stopWindowsElevatedCore(): Promise<void> {
  if (process.platform !== 'win32') return

  const pidFile = windowsCoreHelperPidPath()
  if (existsSync(pidFile)) {
    // Ask the task to stop its own process first, including a native successor.
    await rm(pidFile, { force: true })
    for (let n = 0; n < 20 && existsSync(pidFile + '.active'); n++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  await execFilePromise('schtasks.exe', ['/end', '/tn', WINDOWS_CORE_TASK_NAME], {
    windowsHide: true
  }).catch(() => {})
  await rm(pidFile + '.active', { force: true })
}

async function readHelperRequest(): Promise<WindowsCoreHelperRequest> {
  const data = await readFile(windowsCoreHelperRequestPath(), 'utf8')
  return JSON.parse(data) as WindowsCoreHelperRequest
}

function stopChildProcess(child: ChildProcess | null): void {
  if (!child || child.killed) return

  try {
    child.kill('SIGINT')
  } catch {
    try {
      child.kill()
    } catch {
      // ignore
    }
  }
}

export async function runWindowsCoreHelper(): Promise<void> {
  await managerLogger.info('Windows core helper started')
  const request = await readHelperRequest()
  const core = mihomoCorePath('mihomo')
  if (!Number.isFinite(request.createdAt) || Math.abs(Date.now() - request.createdAt) > 60000)
    throw new Error('Expired core request')
  if (request.cleanup === true) {
    await clearInterruptedDownload(core)
    app.exit(0)
    return
  }
  if (request.restoreHash !== undefined) {
    await restoreBackup(core, request.restoreHash)
    app.exit(0)
    return
  }
  if (
    request.controllerHost !== WINDOWS_CONTROLLER_HOST ||
    !Number.isInteger(request.controllerPort) ||
    request.controllerPort < 1024 ||
    request.controllerPort > 65535 ||
    !/^[a-f0-9]{64}$/u.test(request.secret)
  )
    throw new Error('Invalid controller')
  const relative = path.relative(mihomoWorkDir(), request.workDir)
  if (relative.startsWith('..') || path.isAbsolute(relative))
    throw new Error('Invalid work directory')
  const pidFile = windowsCoreHelperPidPath()
  await writeFile(pidFile, String(process.pid), 'utf8')
  await writeFile(pidFile + '.active', '1', 'utf8')

  const port = request.proxyPort ?? 0
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid proxy port')
  const maintenanceConfig = port
    ? {
        'log-level': 'silent',
        mode: 'rule',
        proxies: [{ name: 'Lite', type: 'http', server: '127.0.0.1', port }],
        rules: ['MATCH,Lite']
      }
    : { 'log-level': 'silent', mode: 'direct' }
  const args = [
    '-d',
    request.maintenance ? path.join(mihomoCoreDir(), 'maintenance') : request.workDir,
    ...(request.maintenance
      ? ['-config', Buffer.from(JSON.stringify(maintenanceConfig)).toString('base64')]
      : []),
    '-ext-ctl',
    `${request.controllerHost}:${request.controllerPort}`,
    '-secret',
    request.secret
  ]

  const child = spawn(core, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })

  await managerLogger.info(
    `Windows core helper spawned mihomo PID ${child.pid ?? 'unknown'} on ${request.controllerHost}:${request.controllerPort}`
  )

  if (child.pid) {
    try {
      os.setPriority(
        child.pid,
        os.constants.priority[request.cpuPriority as keyof typeof os.constants.priority]
      )
    } catch (error) {
      managerLogger.warn('Failed to set elevated core priority', error)
    }
  }

  const stdout = createCappedLogWritableStream(coreLogPath, undefined, request.secret)
  const stderr = createCappedLogWritableStream(coreLogPath, undefined, request.secret)
  child.stdout?.pipe(stdout)
  child.stderr?.pipe(stderr)

  const shutdown = (): void => {
    stopChildProcess(child)
  }

  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('exit', shutdown)
  app.once('before-quit', shutdown)

  const watchdog = request.maintenance
    ? setTimeout(() => {
        void rm(pidFile, { force: true }).catch(() => shutdown())
      }, 160000)
    : undefined
  const watcher = watch(dataDir(), (_event, file) => {
    if ((file && file !== path.basename(pidFile)) || existsSync(pidFile)) return
    watcher.close()
    if (child.exitCode === null) shutdown()
    else
      void stopWindowsSuccessor(
        core,
        request.controllerHost + ':' + request.controllerPort,
        request.secret
      ).catch((e) => managerLogger.warn('Successor cleanup failed', e))
  })
  child.once('close', async (code) => {
    clearTimeout(watchdog)
    watcher.close()
    await rm(pidFile, { force: true }).catch(() => {})
    await rm(pidFile + '.active', { force: true }).catch(() => {})
    app.exit(code ?? 0)
  })
}
