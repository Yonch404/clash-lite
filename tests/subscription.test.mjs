import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mockMain } from './mock.mjs'

test('remote updates deduplicate and keep the last good profile on validation failure', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lite-profile-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'a.yaml')
  const index = join(root, 'profile.yaml')
  await writeFile(file, 'original')
  await writeFile(index, 'items: []')
  let downloads = 0
  let valid = false
  mockMain({
    electron: { app: { getVersion: () => '1.0.0' } },
    '../utils/chromeRequest': {
      get: async () => {
        downloads++
        return { status: 200, data: 'proxies: []', headers: {} }
      }
    },
    '../utils/logger': { createLogger: () => ({ warn: () => {} }) },
    '../utils/dirs': {
      profilePath: () => file,
      profileConfigPath: () => index,
      mihomoWorkDir: assert.fail,
      mihomoProfileWorkDir: assert.fail
    },
    '../utils/template': { defaultProfile: {} },
    '../core/mihomoApi': { mihomoHotReloadConfig: assert.fail },
    '../core/manager': {
      restartCore: assert.fail,
      checkProfileConfig: async (path) => {
        assert.notEqual(path, file)
        if (!valid) throw new Error('invalid rule')
      }
    },
    '../core/factory': {
      generateProfile: async (options) => assert.equal(options.updateRuntimeConfig, false)
    },
    '../core/profileUpdater': { addProfileUpdater: assert.fail, removeProfileUpdater: assert.fail },
    './app': { getAppConfig: async () => ({}) },
    './controledMihomo': { getControledMihomoConfig: async () => ({}) }
  })
  const { createProfile } = await import('../src/main/config/profile.ts')
  const item = { type: 'remote', id: 'a', url: 'https://test.invalid', useProxy: true }
  await Promise.all([1, 2].map(() => assert.rejects(createProfile(item), /invalid rule/)))
  assert.equal(downloads, 1)
  assert.equal(await readFile(file, 'utf8'), 'original')
  valid = true
  await createProfile(item)
  assert.equal(await readFile(file, 'utf8'), 'proxies: []')
})
