import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as flush } from 'node:timers/promises'
import { CoreUpdateScheduler } from '../src/main/core/updater/scheduler.ts'
import { initialState, observeVersion, stateStore } from '../src/main/core/updater/state.ts'
import { stableVersion, isNewer } from '../src/main/core/updater/version.ts'
import { updateWindow, minute, hour, day, retryDelay } from '../src/main/core/updater/policy.ts'
import { TrafficWindow } from '../src/main/core/updater/traffic.ts'
import {
  exclusiveUpdate,
  withStableCore,
  canEnterUpdate
} from '../src/main/core/updater/operations.ts'
import {
  IncompatibleCore,
  CorePermissionRequired,
  backupPath,
  fingerprint,
  journal,
  restoreBackup,
  clearInterruptedDownload
} from '../src/main/core/updater/recovery.ts'
import { checkArguments } from '../src/main/utils/ipcGuard.ts'

const now = new Date(2026, 11, 1, 16).getTime()
const current = 'v1.19.9'
const latest = 'v1.19.10'

function setup(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const ctx = {
    state: initialState(),
    checks: 0,
    applied: [],
    notices: [],
    window: 'idle',
    online: true,
    errors: []
  }
  const updater = new CoreUpdateScheduler({
    read: async () => ctx.state,
    write: async (state) => {
      ctx.state = state
    },
    available: () => ctx.online,
    window: () => ctx.window,
    check: async () => {
      ctx.checks++
      return { current, latest }
    },
    install: async (...args) => {
      ctx.applied.push(args.slice(0, 2))
    },
    notify: (...args) => ctx.notices.push(args),
    changed: () => {},
    log: (error) => ctx.errors.push(error),
    ...overrides
  })
  updater.start(overrides.coldStart)
  t.after(() => updater.stop())
  return Object.assign(ctx, {
    updater,
    tick: async (ms) => {
      t.mock.timers.tick(ms)
      await flush()
    }
  })
}

test('strict stable releases only, no downgrade or IPC update options', () => {
  assert.equal(stableVersion(' v1.20.0\n'), 'v1.20.0')
  for (const invalid of [
    '1.2',
    'alpha-123',
    'v1.2.3-rc1',
    'v1.2.3/evil',
    'v1.02.3',
    null,
    '<html>',
    'v1.0.0\n1.0.1'
  ])
    assert.throws(() => stableVersion(invalid))
  assert.ok(isNewer(latest, current))
  assert.equal(isNewer(current, latest), false)
  assert.equal(isNewer(latest, '1.19.10'), false)
  for (const channel of ['coreUpdateStatus', 'mihomoUpgrade']) {
    checkArguments(channel, [])
    assert.throws(() => checkArguments(channel, [{ force: true }]))
  }
})

test('traffic requires fresh samples, tolerates no burst and never treats sleep as idle', () => {
  const traffic = new TrafficWindow()
  const activity = { now, readySince: now - hour, idleSeconds: 600, traffic, locked: false }
  const policy = (changes = {}, age = hour) => updateWindow(now - age, { ...activity, ...changes })
  const fill = (rate = 0) => {
    for (let i = 179; i >= 0; i--) traffic.record(rate, 0, now - i * 1000)
  }
  assert.equal(policy(), 'wait')
  fill(17000)
  assert.equal(policy(), 'wait')
  assert.equal(policy({ idleSeconds: 180 }, 3 * day), 'idle')
  assert.equal(policy({ idleSeconds: 179 }, 3 * day), 'wait')
  fill()
  assert.equal(policy(), 'idle')
  assert.equal(policy({ readySince: now - minute }), 'wait')
  assert.equal(policy({ idleSeconds: 0 }), 'wait')
  assert.equal(policy({ locked: true, idleSeconds: 0 }), 'idle')
  assert.equal(policy({ now: now + 3000 }), 'wait')
  traffic.record(0, 140000, now)
  assert.equal(policy(), 'wait')
  traffic.record(-1, 0, now)
  assert.equal(policy(), 'wait')
  assert.equal(policy({ idleSeconds: 0 }, 7 * day), 'force')
  const night = now + 11 * hour
  assert.equal(
    updateWindow(night - hour, {
      ...activity,
      now: night,
      idleSeconds: 300,
      traffic: { quiet: () => true }
    }),
    'idle'
  )
})

test('pending age survives a newer patch, restarts and corrupted cache', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'lite-state-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = stateStore(dir)
  const state = observeVersion(initialState(), current, latest, now)
  await store.write(state)
  const saved = await stateStore(dir).read(now + day)
  assert.equal(saved.pendingVersion, latest)
  assert.equal(observeVersion(saved, current, 'v1.20.0', now + day).pendingSince, now)
  assert.equal(observeVersion(saved, latest, current, now + day).pendingSince, 0)
  await writeFile(join(dir, 'core-update.json'), '{')
  assert.deepEqual(await store.read(), initialState())
  await store.write({ ...state, nextRetryAt: now + 2 * day, lastCheckedAt: now + day })
  assert.equal((await store.read(now)).nextRetryAt, 0)
  assert.equal((await store.read(now)).lastCheckedAt, 0)
})

test('first check is deferred, normal check interval is 12h, shutdown cancels timers', async (t) => {
  let checks = 0
  const { updater, tick } = setup(t, {
    check: async () => {
      checks++
      return { current, latest: current }
    }
  })
  await tick(5 * minute - 1)
  assert.equal(checks, 0)
  await tick(5 * minute + 1)
  assert.equal(checks, 1)
  await tick(12 * hour - 1)
  assert.equal(checks, 1)
  await tick(1)
  assert.equal(checks, 2)
  updater.stop()
  await tick(day)
  assert.equal(checks, 2)
})

test('idle assessment does not poll the network, wake grace and offline checks defer updates', async (t) => {
  const c = setup(t)
  c.window = 'wait'
  await c.tick(10 * minute)
  assert.equal(c.state.pendingVersion, latest)
  await c.tick(20 * minute)
  assert.equal(c.checks, 1)
  c.window = 'idle'
  c.updater.suspend()
  await c.tick(day)
  c.updater.resume()
  await c.tick(5 * minute - 1)
  assert.deepEqual(c.applied, [])
  c.online = false
  await c.tick(1)
  c.online = true
  await c.tick(5 * minute)
  assert.deepEqual(c.applied, [[latest, false]])
  assert.equal(c.state.pendingVersion, undefined)
  assert.ok(c.state.lastSuccessfulUpdateAt)
})

test('deadline warning lasts 60s and is invalidated by suspend', async (t) => {
  const c = setup(t)
  c.window = 'force'
  await c.tick(10 * minute)
  assert.deepEqual(c.notices, [['deadline', latest]])
  await c.tick(minute - 1)
  assert.deepEqual(c.applied, [])
  c.updater.suspend()
  c.updater.resume()
  await c.tick(5 * minute)
  assert.equal(c.notices.length, 2)
  await c.tick(minute)
  assert.deepEqual(c.applied, [[latest, false]])
})

test('manual upgrade joins a pending check, no upgrade after shutdown', async (t) => {
  const c = setup(t)
  c.window = 'wait'
  const request = c.updater.run(true)
  assert.equal(c.updater.run(true), request)
  assert.equal(await request, 'updated')
  assert.deepEqual(c.applied, [[latest, true]])
  assert.equal(c.checks, 1)
  const cancelled = c.updater.run(true)
  c.updater.stop()
  assert.equal(await cancelled, 'waiting')
  assert.equal(c.applied.length, 1)
})

test('network failures back off with jitter, permission notification is deduplicated', async (t) => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((n) => retryDelay(n, 0.5) / minute),
    [30, 60, 120, 240, 720, 720]
  )
  const c = setup(t, {
    install: async () => {
      throw new CorePermissionRequired()
    }
  })
  await c.tick(10 * minute)
  assert.equal(c.state.failureCount, 1)
  assert.equal(c.state.needsPermission, true)
  const wait = c.state.nextRetryAt - Date.now()
  assert.ok(wait >= 28 * minute && wait <= 32 * minute)
  await c.tick(wait - 1)
  assert.equal(c.checks, 1)
  await c.tick(1)
  assert.equal(c.state.failureCount, 2)
  assert.deepEqual(c.notices, [['permission', latest]])
})

test('rollback pauses the incompatible release but not the next patch', async (t) => {
  let release = latest
  const attempts = []
  const c = setup(t, {
    check: async () => ({ current, latest: release }),
    install: async (version) => {
      attempts.push(version)
      if (version === latest) throw new IncompatibleCore()
    }
  })
  await c.tick(10 * minute)
  assert.equal(c.state.blockedUntil, Date.now() + day)
  await c.tick(hour)
  assert.equal(attempts.length, 1)
  release = 'v1.19.11'
  await c.tick(11 * hour)
  assert.deepEqual(attempts, [latest, release])
})

test('configuration changes wait for the binary and recover even after errors', async () => {
  const done = Promise.withResolvers()
  const update = exclusiveUpdate(() => done.promise)
  assert.equal(exclusiveUpdate(assert.fail), update)
  let entered = false
  const mutation = withStableCore(async () => {
    entered = true
    assert.equal(canEnterUpdate(), false)
    assert.throws(() => exclusiveUpdate(assert.fail), /busy/)
    await withStableCore(async () => {})
  })
  assert.equal(entered, false)
  done.reject(new Error('download failed'))
  await assert.rejects(update)
  await mutation
  assert.ok(entered && canEnterUpdate())
})

test('only the exact native backup can recover an interrupted replacement', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lite-recovery-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'mihomo')
  const backup = backupPath(file)
  await mkdir(join(root, 'meta-backup'))
  await writeFile(file, 'new')
  await writeFile(backup, 'original')
  const hash = await fingerprint(backup)
  const record = journal(root)
  await record.write({ version: current, target: latest, hash })
  assert.equal((await journal(root).read()).hash, hash)
  await writeFile(backup, 'corrupted')
  await assert.rejects(restoreBackup(file, hash), /integrity/)
  assert.equal(await readFile(file, 'utf8'), 'new')
  await writeFile(backup, 'original')
  await rm(file)
  await restoreBackup(file, hash)
  assert.equal(await readFile(file, 'utf8'), 'original')
  await record.clear()
  assert.equal(await record.read(), undefined)
})

test('stale download cleanup is confined to known native artifacts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lite-incomplete-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'mihomo.exe')
  const temp = join(root, 'meta-update')
  await mkdir(temp)
  const archive = join(temp, 'mihomo-windows-amd64-v3-v1.19.36.zip')
  await writeFile(archive, 'partial')
  await writeFile(join(temp, 'keep.txt'), 'user content')
  await assert.rejects(clearInterruptedDownload(file), /Unexpected file/)
  assert.equal(await readFile(archive, 'utf8'), 'partial')
  await rm(join(temp, 'keep.txt'))
  await clearInterruptedDownload(file)
  await assert.rejects(readFile(archive), { code: 'ENOENT' })
  await clearInterruptedDownload(file)
})

test('active network requests cannot trigger installation after shutdown', async (t) => {
  const response = Promise.withResolvers()
  const c = setup(t, { check: () => response.promise })
  const pending = c.updater.run(true)
  await flush()
  c.updater.stop()
  response.resolve({ current, latest })
  assert.equal(await pending, 'waiting')
  assert.equal(c.applied.length, 0)
})

test('an overdue release on cold start still gives a full warning before installation', async (t) => {
  const saved = observeVersion(initialState(), current, latest, now - 8 * day)
  const c = setup(t, { coldStart: true, read: async () => saved })
  c.window = 'force'
  await flush()
  await c.tick(30000)
  assert.equal(c.notices.length, 1)
  await c.tick(minute - 1)
  assert.equal(c.applied.length, 0)
  await c.tick(1)
  assert.equal(c.applied.length, 1)
})
