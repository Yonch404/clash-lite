import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import { lstat, readFile, readdir, rename, rm, rmdir } from 'fs/promises'
import { dirname, join, basename } from 'path'
import { atomicWrite } from '../../utils/configWrite'

export interface UpdateJournal {
  version: string
  hash: string
  target: string
}

export class CorePermissionRequired extends Error {
  constructor() {
    super('Mihomo update requires permission')
  }
}
export class IncompatibleCore extends Error {}

export function backupPath(core: string): string {
  return join(dirname(core), 'meta-backup', basename(core))
}

export async function fingerprint(file: string): Promise<string> {
  if (!(await lstat(file)).isFile()) throw new Error('Expected a regular core binary')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}

// Never accept a file path from the journal, IPC, or an elevated task request.
export async function checkBackup(core: string, hash: string): Promise<void> {
  const backup = backupPath(core)
  if (!(await lstat(dirname(backup))).isDirectory() || (await fingerprint(backup)) !== hash) {
    throw new Error('Mihomo backup integrity check failed')
  }
}

export async function restoreBackup(core: string, hash: string): Promise<void> {
  await checkBackup(core, hash)
  await rename(backupPath(core), core)
}

// Mihomo requires mkdir("meta-update") to succeed. A killed download can leave
// this directory behind. Do not recurse, follow links or remove unknown entries.
export async function clearInterruptedDownload(core: string): Promise<void> {
  const temp = join(dirname(core), 'meta-update')
  const info = await lstat(temp).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return
  if (!info.isDirectory()) throw new Error('Invalid Mihomo staging directory')
  const entries = await readdir(temp, { withFileTypes: true })
  if (
    !entries.every(
      (entry) =>
        entry.isFile() &&
        /^mihomo-(windows|linux)-(amd64-v[1-4]|arm64)(-v\d+\.\d+\.\d+\.(zip|gz)|\.exe)?$/u.test(
          entry.name
        )
    )
  )
    throw new Error('Unexpected file in Mihomo staging directory')
  for (const entry of entries) await rm(join(temp, entry.name))
  await rmdir(temp)
}

export function journal(dir: string) {
  const file = join(dir, 'core-update-transaction.json')
  return {
    async read(): Promise<UpdateJournal | undefined> {
      const raw = await readFile(file, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!raw) return
      const value = JSON.parse(raw)
      if (
        !/^[a-f0-9]{64}$/u.test(value?.hash) ||
        typeof value.version !== 'string' ||
        typeof value.target !== 'string'
      ) {
        throw new Error('Invalid core update transaction')
      }
      return value
    },
    write: (value: UpdateJournal) => atomicWrite(file, JSON.stringify(value)),
    clear: () => rm(file, { force: true })
  }
}
