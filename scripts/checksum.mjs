import { createReadStream } from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const dir = process.env.CLASH_LITE_DIST || 'dist'
const files = await readdir(dir)
for (const suffix of process.argv.slice(2)) {
  const matches = files.filter((file) => file.endsWith(suffix))
  if (!matches.length) throw new Error('Missing package ending in ' + suffix)
  for (const name of matches) {
    const file = join(dir, name)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    await writeFile(file + '.sha256', hash.digest('hex'))
  }
}
