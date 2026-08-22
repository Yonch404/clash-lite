import { initReactI18next } from 'react-i18next'
import i18n, { initI18n } from '../../shared/i18n'
import { setVersion } from './utils/init'
import { rendererBootstrapStatePromise } from './bootstrap'

// 初始化 React i18next
i18n.use(initReactI18next)

let rendererI18nReady = false

export const rendererBootstrapPromise = rendererBootstrapStatePromise.then(async (bootstrap) => {
  await initI18n({ lng: bootstrap.appConfig.language })
  setVersion(bootstrap.version)
  rendererI18nReady = true
  return bootstrap
})

// 通知主进程语言变更
i18n.on('languageChanged', (lng) => {
  if (rendererI18nReady) {
    window.electron.ipcRenderer.invoke('changeLanguage', lng)
  }
})

export default i18n
