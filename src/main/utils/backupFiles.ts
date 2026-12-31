import { copyFile, lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import AdmZip from 'adm-zip'
import { parse } from './yaml'

const MAX_BYTES = 128 * 1024 * 1024
const ROOT_FILES = ['config.yaml', 'profile.yaml', 'mihomo.yaml']

export function safeProfileId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[a-z0-9_-]{1,128}$/i.test(id) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(id)
  )
}

export function profileFilename(name: string): boolean {
  return name.endsWith('.yaml') && safeProfileId(name.slice(0, -5))
}

function validateYaml(name: string, bytes: Buffer, files: Set<string>): void {
  const value = parse<IProfileConfig>(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid YAML in ' + name)
  if (name !== 'profile.yaml') return
  const ids = new Set<string>()
  if (!Array.isArray(value.items)) throw new Error('Invalid profile index')
  for (const item of value.items) {
    if (
      !safeProfileId(item?.id) ||
      ids.has(item.id.toLowerCase()) ||
      !files.has('profiles/' + item.id + '.yaml')
    ) {
      throw new Error('Invalid or missing profile')
    }
    ids.add(item.id.toLowerCase())
  }
  if (
    value.current &&
    (!safeProfileId(value.current) || !files.has('profiles/' + value.current + '.yaml'))
  ) {
    throw new Error('Missing current profile')
  }
}

export async function restoreBackup(file: string, root: string): Promise<void> {
  const input = await lstat(file)
  if (!input.isFile() || input.size > MAX_BYTES) throw new Error('Invalid backup size or type')
  const zip = new AdmZip(file)
  const entries = zip.getEntries()
  if (entries.length > 2048) throw new Error('Too many backup entries')
  const seen = new Set<string>()
  const files = new Set<string>()
  let total = 0
  for (const entry of entries) {
    const name = entry.entryName
    const type = (entry.attr >>> 16) & 0o170000
    if (
      seen.has(name.toLowerCase()) ||
      (type && type !== (entry.isDirectory ? 0o040000 : 0o100000))
    ) {
      throw new Error('Duplicate or unsafe backup entry')
    }
    seen.add(name.toLowerCase())
    if (entry.isDirectory && name === 'profiles/') continue
    if (
      !ROOT_FILES.includes(name) &&
      !(name.startsWith('profiles/') && profileFilename(name.slice(9)))
    ) {
      throw new Error('Unexpected backup entry')
    }
    total += entry.header.size
    if (total > MAX_BYTES || entry.header.size > 32 * 1024 * 1024)
      throw new Error('Backup too large')
    files.add(name)
  }
  if (!ROOT_FILES.every((name) => files.has(name))) throw new Error('Incomplete backup')

  const stage = await mkdtemp(join(root, '.restore-'))
  const rollback: (() => Promise<void>)[] = []
  let keepStage = false
  try {
    await mkdir(join(stage, 'profiles'))
    for (const entry of entries) {
      if (entry.isDirectory) continue
      const data = entry.getData()
      if (data.length !== entry.header.size) throw new Error('Truncated backup entry')
      validateYaml(entry.entryName, data, files)
      await writeFile(join(stage, entry.entryName), data, { flag: 'wx', mode: 0o600 })
    }
    const dir = join(root, 'profiles')
    await mkdir(dir, { recursive: true })
    if (!(await lstat(dir)).isDirectory()) throw new Error('Invalid profiles directory')
    for (const name of files) {
      const target = join(root, name)
      const previous = join(stage, 'old-' + rollback.length)
      const existing = await lstat(target).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (existing) {
        if (!existing.isFile()) throw new Error('Unsafe restore target')
        await copyFile(target, previous)
      }
      await rename(join(stage, name), target)
      rollback.push(() => (existing ? rename(previous, target) : rm(target, { force: true })))
    }
  } catch (error) {
    for (const undo of rollback.reverse()) {
      try {
        await undo()
      } catch {
        keepStage = true
      }
    }
    if (keepStage)
      throw new Error('Backup rollback incomplete. Recovery files in ' + stage, { cause: error })
    throw error
  } finally {
    if (!keepStage) await rm(stage, { recursive: true, force: true })
  }
}
