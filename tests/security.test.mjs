import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sameDocument, webUrl, checkArguments } from '../src/main/utils/ipcGuard.ts'

test('IPC allows hash routes and rejects other documents and dangerous inputs', () => {
  const page = 'file:///C:/App/index.html'
  assert.ok(sameDocument(page + '#/profiles', page))
  assert.ok(!sameDocument('file:///C:/App/other.html', page))
  assert.ok(!sameDocument('https://trusted.example.evil/', 'https://trusted.example/'))
  assert.ok(webUrl('https://example.org'))
  for (const url of ['javascript:void(0)', 'file:///tmp/f', 'custom:app', 'https://a@example.org'])
    assert.ok(!webUrl(url))
  for (const id of ['../foo', 'a:b', 'CON', '__proto__', 'a\\b']) {
    assert.throws(() => checkArguments('setProfileStr', [id, '']))
    assert.throws(() => checkArguments('openFile', ['profile', id]))
    assert.throws(() => checkArguments('setProfileConfig', [{ items: [{ id }] }]))
  }
  checkArguments('addProfileItem', [{ type: 'local', file: 'proxies: []' }])
  checkArguments('addProfileItem', [{ type: 'remote', url: 'https://example.com/a' }])
})
