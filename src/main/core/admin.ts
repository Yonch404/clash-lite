import { execFile } from 'child_process'
import { promisify } from 'util'
import { managerLogger } from '../utils/logger'

const execFilePromise = promisify(execFile)
let adminPrivilegePromise: Promise<boolean> | null = null

export async function checkAdminPrivileges(): Promise<boolean> {
  if (process.platform !== 'win32') {
    return true
  }

  if (adminPrivilegePromise) return adminPrivilegePromise

  adminPrivilegePromise = (async () => {
    try {
      await execFilePromise('fltmc.exe', [], { windowsHide: true, timeout: 1500 })
      managerLogger.info('Admin privileges confirmed via fltmc')
      return true
    } catch (fltmcError: unknown) {
      const errorCode = (fltmcError as { code?: number })?.code || 0
      managerLogger.debug(`fltmc failed with code ${errorCode}, trying net session as fallback`)

      try {
        await execFilePromise('net.exe', ['session'], { windowsHide: true, timeout: 1500 })
        managerLogger.info('Admin privileges confirmed via net session')
        return true
      } catch (netSessionError: unknown) {
        const netErrorCode = (netSessionError as { code?: number })?.code || 0
        managerLogger.debug(
          `Both fltmc and net session failed, no admin privileges. Error codes: fltmc=${errorCode}, net=${netErrorCode}`
        )
        return false
      }
    }
  })()

  return adminPrivilegePromise
}
