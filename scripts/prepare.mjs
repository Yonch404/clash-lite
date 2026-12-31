import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { createGunzip } from 'node:zlib'
import AdmZip from 'adm-zip'
import assets from './resources.json' with { type: 'json' }

const platform = process.platform
const windows = platform === 'win32'
const arch = process.argv[2]?.replace(/^--/, '') ?? process.arch
if (!['win32', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch)) {
  throw new Error('Unsupported resource target ' + platform + '-' + arch)
}
const abi = windows
  ? 'msvc'
  : process.report.getReport().header.glibcVersionRuntime
    ? 'gnu'
    : 'musl'
const sysproxy = 'sysproxy.' + platform + '-' + arch + '-' + abi + '.node'
const cache = 'node_modules/.cache/clash-lite'
const font = 'src/renderer/src/assets/NotoColorEmoji.ttf'
const geo = {
  'country.mmdb': 'country-lite.mmdb',
  'geoip.metadb': 'geoip.metadb',
  'geoip.dat': 'geoip.dat',
  'geosite.dat': 'geosite.dat',
  'ASN.mmdb': 'GeoLite2-ASN.mmdb'
}

async function retry(task) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task()
    } catch (error) {
      if (attempt >= 3) throw error
      console.warn(error.message)
      await delay(attempt * 1000)
    }
  }
}

async function release(repo, tag) {
  return retry(async () => {
    const response = await fetch('https://api.github.com/repos/' + repo + '/releases/' + tag, {
      signal: AbortSignal.timeout(30000),
      headers: process.env.GITHUB_TOKEN
        ? { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN }
        : {}
    })
    if (!response.ok) throw new Error(repo + ' HTTP ' + response.status)
    const info = await response.json()
    return {
      version: info.tag_name,
      files: Object.fromEntries(
        info.assets.map((asset) => [
          asset.name,
          { url: asset.browser_download_url, sha256: asset.digest?.replace(/^sha256:/, '') }
        ])
      )
    }
  })
}

async function matches(file, sha256) {
  if (!existsSync(file)) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex') === sha256
}

async function fetchAsset(stage, asset, existing) {
  if (!asset || !/^[a-f0-9]{64}$/.test(asset.sha256) || !asset.url.startsWith('https://')) {
    throw new Error('Missing resource or SHA-256 for ' + existing)
  }
  const { url, sha256 } = asset
  const cached = join(cache, sha256)
  if (await matches(cached, sha256)) return cached
  const temp = join(stage, sha256 + '.part')
  await retry(async () => {
    if (existing && (await matches(existing, sha256))) await copyFile(existing, temp)
    else {
      console.log('Downloading', url)
      const response = await fetch(url, { signal: AbortSignal.timeout(180000) })
      if (!response.ok || !response.body) throw new Error(url + ' HTTP ' + response.status)
      await pipeline(response.body, createWriteStream(temp))
    }
    if (!(await matches(temp, sha256))) throw new Error('SHA-256 mismatch ' + url)
    await rename(temp, cached)
  })
  return cached
}

async function prepare(stage) {
  const { version, files: cores } = await release('MetaCubeX/mihomo', 'latest')
  const { files: rules } = await release('MetaCubeX/meta-rules-dat', 'tags/latest')
  const coreName =
    'mihomo-' +
    (windows ? 'windows' : 'linux') +
    '-' +
    (arch === 'x64' ? 'amd64-v3' : 'arm64') +
    '-' +
    version +
    (windows ? '.zip' : '.gz')
  const files = join(stage, 'files')
  const sidecar = join(stage, 'sidecar')
  await mkdir(files)
  await mkdir(sidecar)
  const resources = [
    ...Object.entries(geo).map(([name, source]) => ['files/' + name, rules[source]]),
    ['files/chrome.pem', assets['chrome.pem']],
    ['sidecar/' + sysproxy, assets[sysproxy]]
  ]
  if (windows)
    resources.push(
      ['files/7za.exe', assets['7za-' + arch]],
      ['files/enableLoopback.exe', assets['enableLoopback.exe']]
    )

  const tasks = resources.map(([name, asset]) => async () => {
    await copyFile(await fetchAsset(stage, asset, join('extra', name)), join(stage, name))
  })
  tasks.push(
    async () => {
      await copyFile(
        await fetchAsset(stage, assets['NotoColorEmoji.ttf'], font),
        join(stage, 'font')
      )
    },
    async () => {
      const archive = await fetchAsset(stage, cores[coreName])
      const target = join(sidecar, windows ? 'mihomo.exe' : 'mihomo')
      if (windows) {
        const binaries = new AdmZip(archive)
          .getEntries()
          .filter((entry) => /^mihomo[^/]*\.exe$/i.test(entry.entryName))
        if (binaries.length !== 1) throw new Error('Invalid Mihomo archive')
        await writeFile(target, binaries[0].getData())
      } else {
        await pipeline(createReadStream(archive), createGunzip(), createWriteStream(target))
        await chmod(target, 0o755)
      }
    }
  )
  if (windows)
    tasks.push(async () => {
      const archive = await fetchAsset(stage, assets[arch + '.zip'])
      const target = join(files, 'TrafficMonitor')
      new AdmZip(archive).extractAllTo(target)
      if (!existsSync(join(target, 'TrafficMonitor.exe'))) throw new Error('Missing TrafficMonitor')
    })

  async function worker() {
    while (tasks.length) await tasks.shift()()
  }
  const results = await Promise.allSettled([worker(), worker(), worker()])
  for (const result of results) if (result.status === 'rejected') throw result.reason
  if (
    !(await readFile(join(files, 'chrome.pem'), 'utf8')).includes('-----BEGIN CERTIFICATE-----')
  ) {
    throw new Error('Invalid Chrome CA bundle')
  }

  // Only replace generated outputs once every download and extraction has succeeded.
  const rollback = []
  try {
    for (const [name, target] of [
      ['files', 'extra/files'],
      ['sidecar', 'extra/sidecar'],
      ['font', font]
    ]) {
      const source = join(stage, name)
      const previous = join(stage, name + '.previous')
      if (existsSync(target)) {
        await rename(target, previous)
        rollback.unshift(() => rename(previous, target))
      }
      await rename(source, target)
      rollback.unshift(() => rename(target, source))
    }
  } catch (error) {
    try {
      for (const undo of rollback) await undo()
    } catch (recoveryError) {
      const saved = await mkdtemp(join(cache, 'recovery-'))
      await rename(stage, join(saved, 'resources'))
      throw new Error('Recover previous outputs from ' + saved, { cause: recoveryError })
    }
    throw error
  }
  console.log('Verified resources for', platform, arch, version)
}

await mkdir(cache, { recursive: true })
await mkdir('extra', { recursive: true })
const lock = join(cache, 'prepare.lock')
await writeFile(lock, String(process.pid), { flag: 'wx' }).catch((error) => {
  if (error.code !== 'EEXIST') throw error
  throw new Error(
    'Another resource build owns ' + lock + '. Check the PID before removing a stale lock.'
  )
})
try {
  const stage = await mkdtemp('extra/.prepare-')
  try {
    await prepare(stage)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
} finally {
  await rm(lock, { force: true })
}
