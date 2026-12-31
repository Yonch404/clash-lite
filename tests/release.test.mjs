import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'

test('publishing uses one dev version, keeps source notes intact and hashes final packages', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'lite-release-'))
  t.after(() => rm(cwd, { force: true, recursive: true }))
  const version = '1.6.1-d1231.1234567'
  const env = {
    ...process.env,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    CLASH_LITE_BUILD_VERSION: version,
    CLASH_LITE_DIST: cwd
  }
  const run = (script, ...args) =>
    execFileSync(process.execPath, [resolve('scripts/' + script + '.mjs'), ...args], {
      cwd,
      env,
      stdio: 'pipe'
    })
  const read = (name) => readFile(join(cwd, name), 'utf8')
  await writeFile(join(cwd, 'changelog.md'), 'notes')
  await writeFile(join(cwd, 'package.json'), '{"version":"1.6.1"}')
  run('update-version')
  run('updater')
  run('updater')
  assert.equal(JSON.parse(await read('package.json')).version, version)
  assert.equal(await read('changelog.md'), 'notes')
  assert.deepEqual(parse(await read('latest.yml')), { version, changelog: 'notes' })
  const notes = await read('release-notes.md')
  assert.ok(notes.includes('/dev/clash-lite-windows-' + version + '-arm64-setup.exe'))
  assert.equal(notes.match(/\/dev\/clash-lite-/g).length, 8)
  const name = 'app-portable.7z'
  await writeFile(join(cwd, name), 'PORTABLE')
  run('checksum', 'portable.7z')
  assert.equal(await read(name + '.sha256'), createHash('sha256').update('PORTABLE').digest('hex'))
  assert.throws(() => run('checksum', 'setup.exe'))
})
