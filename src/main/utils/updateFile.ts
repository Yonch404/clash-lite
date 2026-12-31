import { createHash, randomUUID } from 'crypto'
import { createReadStream, createWriteStream } from 'fs'
import { lstat, rename, rm } from 'fs/promises'
import type { Readable } from 'stream'
import { pipeline } from 'stream/promises'

export function validateVersion(version: string): string {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w-]+(?:\.[\w-]+)*)?$/.test(version)) {
    throw new Error('Invalid update version')
  }
  return version
}

export async function verifiedUpdate(
  file: string,
  checksum: string,
  download: (save: (stream: Readable) => Promise<void>) => Promise<void>,
  verifying: () => void
): Promise<void> {
  const expected = checksum.trim().split(/\s+/)[0].toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Invalid SHA-256')
  const stat = await lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (stat) {
    if (!stat.isFile()) throw new Error('Invalid update cache')
    verifying()
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    if (hash.digest('hex') === expected) return
    await rm(file)
  }

  let saved = false
  await download(async (stream) => {
    const temp = file + '.' + randomUUID() + '.part'
    const hash = createHash('sha256')
    try {
      await pipeline(
        stream,
        async function* (source) {
          for await (const chunk of source) {
            hash.update(chunk)
            yield chunk
          }
        },
        createWriteStream(temp, { flags: 'wx', mode: 0o600 })
      )
      verifying()
      if (hash.digest('hex') !== expected) throw new Error('Update SHA-256 mismatch')
      await rename(temp, file)
      saved = true
    } finally {
      await rm(temp, { force: true })
    }
  })
  if (!saved) throw new Error('Missing update body')
}
