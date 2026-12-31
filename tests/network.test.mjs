import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { mockMain } from './mock.mjs'

test('HTTPS and latency probes trust only the bundle and reuse the CONNECT tunnel', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lite-ca-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const key = join(root, 'key.pem')
  const cert = join(root, 'chrome.pem')
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-config',
        '-',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1'
      ],
      { input: '[req]\ndistinguished_name=dn\n[dn]\n', stdio: 'pipe', windowsHide: true }
    )
  } catch (error) {
    if (error.code === 'ENOENT' && !process.env.CI) return t.skip('OpenSSL unavailable')
    throw error
  }
  mockMain({ './dirs': { resourcesFilesDir: () => root } })
  const client = await import('../src/main/utils/chromeRequest.ts')
  const server = https.createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    (_req, res) => res.end('ok')
  )
  const tunnel = http.createServer()
  let count = 0
  tunnel.on('connect', (_req, socket) => {
    count++
    const target = net.connect(server.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      socket.pipe(target).pipe(socket)
    })
    target.on('error', () => socket.destroy())
    socket.on('error', () => target.destroy())
  })
  t.after(() => {
    client.abortPendingRequests()
    server.close()
    tunnel.close()
  })
  for (const service of [server, tunnel]) {
    service.listen(0, '127.0.0.1')
    await once(service, 'listening')
  }
  const direct = 'https://127.0.0.1:' + server.address().port
  const proxy = { protocol: 'http', host: '127.0.0.1', port: tunnel.address().port }
  assert.equal((await client.get(direct)).data, 'ok')
  await assert.rejects(client.get('http://localhost', { httpsOnly: true }), /HTTPS required/)
  // This port is not the HTTPS server. Only the CONNECT proxy can route the request.
  const url = 'https://localhost:' + tunnel.address().port
  assert.equal((await client.get(url, { proxy, timeout: 2000 })).data, 'ok')
  assert.notEqual(
    await client.measureNetworkLatency(url, { proxy, warmup: false, samples: 1 }),
    null
  )
  await assert.rejects(client.get('https://wrong.invalid', { proxy, timeout: 2000 }), {
    code: 'ERR_TLS_CERT_ALTNAME_INVALID'
  })
  assert.equal(count, 3)
})
