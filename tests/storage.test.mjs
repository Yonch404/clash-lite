import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import AdmZip from 'adm-zip'
import { restoreBackup } from '../src/main/utils/backupFiles.ts'
import { atomicWrite, withConfigLock } from '../src/main/utils/configWrite.ts'
import { verifiedUpdate, validateVersion } from '../src/main/utils/updateFile.ts'
import { deepMerge } from '../src/main/utils/merge.ts'

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'lite-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('configuration queue survives a failed write and nested reads', async (t) => {
  const dir = await temp(t)
  const target = join(dir, 'config.yaml')
  await mkdir(target)
  const failed = withConfigLock(() => atomicWrite(target, 'bad'))
  const saved = withConfigLock(async () => {
    await rm(target, { recursive: true })
    await withConfigLock(() => atomicWrite(target, 'good'))
  })
  await assert.rejects(failed)
  await saved
  assert.deepEqual(await readdir(dir), ['config.yaml'])
  assert.equal(await readFile(target, 'utf8'), 'good')
  deepMerge(
    {},
    JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":1}}}')
  )
  assert.equal({}.polluted, undefined)
})

test('updates reject path traversal and invalid checksums and repair bad cache', async (t) => {
  const dir = await temp(t)
  const file = join(dir, 'setup.exe')
  assert.throws(() => validateVersion('../1.2.3'))
  assert.equal(validateVersion('1.6.1-d0101.abc'), '1.6.1-d0101.abc')
  const sha = createHash('sha256').update('good').digest('hex')
  const save = (body) =>
    verifiedUpdate(
      file,
      sha,
      (fn) => fn(Readable.from([Buffer.from(body)])),
      () => {}
    )
  await assert.rejects(verifiedUpdate(file, 'invalid', assert.fail, assert.fail), /SHA-256/)
  await writeFile(file, 'corrupt')
  await assert.rejects(save('bad'), /mismatch/)
  assert.deepEqual(await readdir(dir), [])
  await save('good')
  await verifiedUpdate(file, sha, assert.fail, () => {})
  assert.equal(await readFile(file, 'utf8'), 'good')
})

test('backup validates all entries before replacing files and rolls back on failure', async (t) => {
  const dir = await temp(t)
  const config = join(dir, 'config.yaml')
  const file = join(dir, 'backup.zip')
  const restore = (extra = {}, index = 'items: []') => {
    const zip = new AdmZip()
    for (const [name, content] of Object.entries({
      'config.yaml': 'key: 1',
      'mihomo.yaml': 'mode: rule',
      'profile.yaml': index,
      'profiles/default.yaml': 'proxies: []',
      ...extra
    }))
      zip.addFile(name, Buffer.from(content))
    zip.writeZip(file)
    return restoreBackup(file, dir)
  }
  await writeFile(config, 'original')
  await assert.rejects(restore({ 'work/core.exe': 'bad' }))
  await assert.rejects(restore({ 'profiles/CON.yaml': 'bad' }))
  await assert.rejects(restore({ 'profiles/foo.yaml': 'bad: [' }))
  await assert.rejects(restore({}, 'items: [{ id: ../other }]'))
  await mkdir(join(dir, 'profile.yaml'))
  await assert.rejects(restore(), /Unsafe restore target/)
  assert.equal(await readFile(config, 'utf8'), 'original')
  await rm(join(dir, 'profile.yaml'), { recursive: true })
  await restore()
  assert.equal(await readFile(config, 'utf8'), 'key: 1')
  assert.equal(await readFile(join(dir, 'profiles/default.yaml'), 'utf8'), 'proxies: []')
})
