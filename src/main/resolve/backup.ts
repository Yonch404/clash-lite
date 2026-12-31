import { existsSync, lstatSync, readdirSync } from 'fs'
import { join } from 'path'
import dayjs from 'dayjs'
import AdmZip from 'adm-zip'
import { dialog } from 'electron'
import i18next from 'i18next'
import { withStableCore } from '../core/updater/operations'
import { withConfigLock } from '../utils/configWrite'
import { profileFilename, restoreBackup } from '../utils/backupFiles'
import { getAppConfig, getProfileConfig, getControledMihomoConfig } from '../config'
import { systemLogger } from '../utils/logger'
import {
  appConfigPath,
  controledMihomoConfigPath,
  dataDir,
  profileConfigPath,
  profilesDir
} from '../utils/dirs'

function createBackupZip(): AdmZip {
  const zip = new AdmZip()

  const files = [appConfigPath(), controledMihomoConfigPath(), profileConfigPath()]
  for (const file of files) {
    if (!lstatSync(file).isFile()) throw new Error('Invalid backup source')
    zip.addLocalFile(file)
  }
  const dir = profilesDir()
  if (existsSync(dir) && lstatSync(dir).isDirectory()) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && profileFilename(entry.name))
        zip.addLocalFile(join(dir, entry.name), 'profiles')
    }
  }
  return zip
}

export async function exportLocalBackup(): Promise<boolean> {
  const zip = createBackupZip()

  const date = new Date()
  const zipFileName = `clash-lite-backup-${dayjs(date).format('YYYY-MM-DD_HH-mm-ss')}.zip`
  const result = await dialog.showSaveDialog({
    title: i18next.t('localBackup.export.title'),
    defaultPath: zipFileName,
    filters: [
      { name: 'ZIP Files', extensions: ['zip'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  })

  if (!result.canceled && result.filePath) {
    zip.writeZip(result.filePath)
    await systemLogger.info(`Local backup exported to: ${result.filePath}`)
    return true
  }
  return false
}

export async function importLocalBackup(): Promise<boolean> {
  return withStableCore(async () => {
    const result = await dialog.showOpenDialog({
      title: i18next.t('localBackup.import.title'),
      filters: [
        { name: 'ZIP Files', extensions: ['zip'] },
        { name: 'All Files', extensions: ['*'] }
      ],
      properties: ['openFile']
    })

    if (!result.canceled && result.filePaths.length > 0) {
      const filePath = result.filePaths[0]
      await withConfigLock(async () => {
        await restoreBackup(filePath, dataDir())
        await Promise.all([
          getAppConfig(true),
          getProfileConfig(true),
          getControledMihomoConfig(true)
        ])
      })
      await systemLogger.info(`Local backup imported from: ${filePath}`)
      return true
    }
    return false
  })
}
