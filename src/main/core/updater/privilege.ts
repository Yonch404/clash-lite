import { randomBytes, randomInt } from 'crypto'
import { mkdir, rmdir } from 'fs/promises'
import { dirname, join } from 'path'
import { setTimeout as delay } from 'timers/promises'
import axios, { type AxiosInstance } from 'axios'
import { coreLogPath, mihomoCorePath, mihomoWorkDir } from '../../utils/dirs'
import { findAvailablePort } from '../../resolve/server'
import {
  ensureLinuxCoreHelperService,
  linuxCoreMaintenance,
  shouldUseLinuxElevatedCoreHelper,
  stopLinuxElevatedCore
} from '../linuxElevated'
import {
  ensureWindowsElevatedCoreTask,
  isTaskCurrent,
  restoreWindowsCore,
  startWindowsElevatedCore,
  stopWindowsElevatedCore
} from '../windowsElevated'
import { checkBackup, restoreBackup } from './recovery'

export class CorePermissionRequired extends Error {
  constructor() {
    super('Mihomo update requires permission')
  }
}

// fs.access(W_OK) does not reliably reflect Windows ACLs.
export async function canReplaceCore(): Promise<boolean> {
  const probe = join(dirname(mihomoCorePath('mihomo')), '.probe-' + randomBytes(8).toString('hex'))
  try {
    await mkdir(probe)
    await rmdir(probe)
    return true
  } catch {
    return false
  }
}

export async function restoreCore(hash: string): Promise<void> {
  const core = mihomoCorePath('mihomo')
  await checkBackup(core, hash)
  if (shouldUseLinuxElevatedCoreHelper()) await linuxCoreMaintenance('restore', { hash })
  else if (await canReplaceCore()) await restoreBackup(core, hash)
  else if (process.platform === 'win32') await restoreWindowsCore(hash)
  else throw new CorePermissionRequired()
}

// Non-TUN sessions normally run unelevated. Keep that process serving traffic while a
// short-lived instance of the same installed binary runs its own /upgrade. No user
// profile, TUN, mixed port, or renderer-provided paths are passed to this instance.
export async function withMaintenanceCore<T>(
  manual: boolean,
  signal: AbortSignal,
  run: (client: AxiosInstance) => Promise<T>
): Promise<T> {
  const win = process.platform === 'win32'
  if (win) {
    if (!manual && !(await isTaskCurrent())) throw new CorePermissionRequired()
    await ensureWindowsElevatedCoreTask()
  } else if (shouldUseLinuxElevatedCoreHelper()) {
    if (manual) await ensureLinuxCoreHelperService()
  } else throw new CorePermissionRequired()
  const port = await findAvailablePort(randomInt(30000, 50000))
  const secret = randomBytes(32).toString('hex')
  const client = axios.create({
    baseURL: 'http://127.0.0.1:' + port,
    headers: { Authorization: 'Bearer ' + secret },
    timeout: 1000,
    proxy: false,
    maxRedirects: 0
  })
  signal.throwIfAborted()
  try {
    if (win) {
      await startWindowsElevatedCore({
        maintenance: true,
        workDir: mihomoWorkDir(),
        controllerHost: '127.0.0.1',
        controllerPort: port,
        secret,
        logPath: coreLogPath(),
        cpuPriority: 'PRIORITY_NORMAL',
        createdAt: Date.now()
      })
    } else {
      await linuxCoreMaintenance('maintenance', { controllerPort: port, secret }).catch((error) => {
        if (!manual) throw new CorePermissionRequired()
        throw error
      })
    }
    for (let i = 0; i < 60; i++) {
      await delay(200, undefined, { signal })
      const response = await client.get('/version', { signal }).catch(() => undefined)
      if (response?.data?.version) return await run(client)
    }
    throw new Error('Maintenance controller not ready')
  } finally {
    if (win) await stopWindowsElevatedCore()
    else await stopLinuxElevatedCore()
  }
}
