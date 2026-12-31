import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const arch = process.argv[2]
assert.ok(['arm64', 'x64'].includes(arch))
const windows = process.platform === 'win32'
const dir = process.env.CLASH_LITE_DIST || 'dist'
const unpacked = (await readdir(dir)).filter((name) => name.endsWith('-unpacked'))
assert.equal(unpacked.length, 1, 'Expected one unpacked app')
const root = join(dir, unpacked[0])
const resources = join(root, 'resources')

async function checkArch(name) {
  const file = await open(name, 'r')
  try {
    const header = Buffer.alloc(64)
    await file.read(header, 0, 64, 0)
    if (windows) {
      assert.equal(header.readUInt16LE(), 0x5a4d, name)
      await file.read(header, 0, 6, header.readUInt32LE(60))
      assert.equal(header.readUInt32LE(), 0x4550, name)
      assert.equal(header.readUInt16LE(4), arch === 'arm64' ? 0xaa64 : 0x8664, name)
    } else {
      assert.equal(header.readUInt32BE(), 0x7f454c46, name)
      assert.equal(header.readUInt16LE(18), arch === 'arm64' ? 183 : 62, name)
    }
  } finally {
    await file.close()
  }
}

const sidecar = join(resources, 'sidecar')
const native = (await readdir(sidecar)).filter((name) => name.endsWith('.node'))
assert.equal(native.length, 1)
assert.ok(native[0].includes(process.platform + '-' + arch + '-'))
await checkArch(join(root, windows ? 'Clash Lite.exe' : 'clash-lite'))
await checkArch(join(sidecar, native[0]))
await checkArch(join(sidecar, windows ? 'mihomo.exe' : 'mihomo'))
if (windows) await checkArch(join(resources, 'files', '7za.exe'))
assert.ok((await stat(join(resources, 'files', 'chrome.pem'))).size > 0)
const size = (await stat(join(resources, 'app.asar'))).size
console.log('Verified', process.platform, arch, 'app.asar bytes', size)
