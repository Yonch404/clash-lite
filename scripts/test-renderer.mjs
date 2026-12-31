import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import electron from 'electron'

const dir = mkdtempSync(join(tmpdir(), 'lite-render-'))
try {
  const result = spawnSync(electron, ['tests/renderer.cjs', '--user-data-dir=' + dir], {
    windowsHide: true,
    stdio: 'inherit',
    timeout: 60000
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
