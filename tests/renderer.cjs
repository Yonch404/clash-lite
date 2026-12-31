const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron')
const { resolve } = require('node:path')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')

app.disableHardwareAcceleration()
const state = {
  version: '1.6.1',
  appConfig: {
    appTheme: 'light',
    language: 'en',
    sysProxy: { enable: false, mode: 'manual' },
    autoCheckUpdate: false,
    disableAnimations: true
  },
  profileConfig: { items: [] },
  controledMihomoConfig: { mode: 'rule', tun: { enable: false }, 'mixed-port': 7890 },
  coreReady: false
}
const responses = {
  getRendererBootstrapState: state,
  getAppConfig: state.appConfig,
  getProfileConfig: state.profileConfig,
  getControledMihomoConfig: state.controledMihomoConfig,
  isCoreReady: false,
  mihomoVersion: { version: 'v1.19.35', meta: true },
  coreUpdateStatus: { phase: 'idle', pendingVersion: 'v1.19.36', needsPermission: false },
  mihomoGroupSummaries: []
}
const channels = readFileSync('src/preload/index.ts', 'utf8')
  .split('const validInvokeChannels = [')[1]
  .split(']')[0]
for (const [, key] of channels.matchAll(/'([a-zA-Z0-9-]+)'/g))
  ipcMain.handle(key, () => responses[key])

async function render(mode, theme) {
  state.appConfig.appTheme = mode
  nativeTheme.themeSource = theme
  const window = new BrowserWindow({
    show: false,
    width: 1040,
    height: 720,
    webPreferences: {
      preload: resolve('out/preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  const wc = window.webContents
  wc.on('console-message', (details) => {
    if (details.level === 'error') console.error(details.message)
  })
  await window.loadFile(resolve('out/renderer/index.html'))
  try {
    await wc.executeJavaScript(`window.electron.ipcRenderer.on('updateDownloadProgress', (event,data)=>{
      window.testProgress = event === undefined && data.percent === 51
    })`)
    wc.send('updateDownloadProgress', { percent: 51 })
    for (let index = 0; index < 50; index++) {
      if (await wc.executeJavaScript('window.testProgress !== undefined')) break
      await delay(20)
    }
    assert.equal(await wc.executeJavaScript('window.testProgress'), true)
    assert.equal(await wc.executeJavaScript("typeof require === 'undefined' && !window.api"), true)
    for (let i = 0; i < 100; i++) {
      const colors = await wc.executeJavaScript(`(()=>{
        const card=document.querySelector('.sider-card-interactive:not(.sider-card-selected)')
        const bg=document.querySelector('.h-screen.bg-background')
        if(!card||!bg||!document.documentElement.classList.contains('${theme}'))return null
        const color=node=>getComputedStyle(node).backgroundColor
        card.style.transition='none'
        const base=color(card)
        card.setAttribute('data-hover','true')
        const hover=color(card)
        card.removeAttribute('data-hover')
        return {base,hover,background:color(bg),body:color(document.body),shadow:getComputedStyle(card).boxShadow}
      })()`)
      if (!colors) {
        await delay(60)
        continue
      }
      console.log(mode, theme, colors.base, colors.background, colors.hover)
      assert.equal(colors.background, theme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)')
      for (const color of Object.values(colors)) assert.notEqual(color, 'rgba(0, 0, 0, 0)')
      assert.equal(colors.background, colors.body)
      if (theme === 'dark') assert.notEqual(colors.base, colors.background)
      else assert.match(colors.shadow, /rgba\(0, 0, 0, 0\.\d+\)/)
      assert.notEqual(colors.hover, colors.base)
      if (mode === 'light') {
        await wc.executeJavaScript("location.hash='/mihomo'")
        const waitForText = async (value) => {
          for (let i = 0; i < 80; i++) {
            if (
              await wc.executeJavaScript(
                'document.body.innerText.includes(' + JSON.stringify(value) + ')'
              )
            )
              return
            await delay(50)
          }
          assert.fail(await wc.executeJavaScript('document.body.innerText.slice(0,400)'))
        }
        await waitForText('v1.19.36')
        await waitForText('v1.19.35')
        wc.send('core-update-status', {
          phase: 'installing',
          pendingVersion: 'v1.19.36',
          needsPermission: false
        })
        await waitForText('Updating')
        wc.send('core-update-status', { phase: 'idle', needsPermission: false })
        await waitForText('Automatic updates are enabled')
      }
      return colors
    }
    throw new Error(
      'Renderer did not load ' +
        (await wc.executeJavaScript('document.body.innerText.slice(0,250)'))
    )
  } finally {
    window.destroy()
  }
}
app.on('window-all-closed', () => {})
app
  .whenReady()
  .then(async () => {
    const light = await render('light', 'light')
    const dark = await render('dark', 'dark')
    assert.notEqual(light.background, dark.background)
    assert.deepEqual(await render('system', 'dark'), dark)
    assert.deepEqual(await render('system', 'light'), light)
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
