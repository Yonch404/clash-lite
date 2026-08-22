import i18next, { BackendModule, InitOptions, ResourceKey } from 'i18next'

type SupportedLanguage = NonNullable<IAppConfig['language']>
type LocaleModule = { default: ResourceKey }

export const supportedLanguages: SupportedLanguage[] = ['en-US', 'zh-CN', 'zh-TW', 'ru-RU', 'fa-IR']

const localeLoaders: Record<SupportedLanguage, () => Promise<LocaleModule>> = {
  'en-US': () => import('../renderer/src/locales/en-US.json'),
  'zh-CN': () => import('../renderer/src/locales/zh-CN.json'),
  'zh-TW': () => import('../renderer/src/locales/zh-TW.json'),
  'ru-RU': () => import('../renderer/src/locales/ru-RU.json'),
  'fa-IR': () => import('../renderer/src/locales/fa-IR.json')
}

const localePromises = new Map<SupportedLanguage, Promise<ResourceKey>>()

function normalizeLanguage(language: string | undefined): SupportedLanguage {
  return supportedLanguages.includes(language as SupportedLanguage)
    ? (language as SupportedLanguage)
    : 'zh-CN'
}

function loadLocale(language: string): Promise<ResourceKey> {
  const normalized = normalizeLanguage(language)
  let promise = localePromises.get(normalized)
  if (!promise) {
    promise = localeLoaders[normalized]().then((module) => module.default)
    localePromises.set(normalized, promise)
  }
  return promise
}

const localeBackend: BackendModule = {
  type: 'backend',
  init: () => {},
  read: (language, _namespace, callback) => {
    void loadLocale(language).then(
      (translation) => callback(null, translation),
      (error) => callback(error instanceof Error ? error : String(error), null)
    )
  }
}

i18next.use(localeBackend)

export const defaultConfig: InitOptions = {
  lng: 'zh-CN',
  fallbackLng: 'en-US',
  supportedLngs: supportedLanguages,
  load: 'currentOnly',
  partialBundledLanguages: true,
  interpolation: {
    escapeValue: false
  }
}

export const initI18n = async (options: InitOptions = {}): Promise<typeof i18next> => {
  await i18next.init({
    ...defaultConfig,
    ...options
  })
  return i18next
}

export default i18next
