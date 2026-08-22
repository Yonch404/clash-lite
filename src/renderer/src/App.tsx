import { useTheme } from 'next-themes'
import { lazy, Suspense, useCallback, useEffect, useRef } from 'react'
import { NavigateFunction, useLocation, useNavigate, useRoutes } from 'react-router-dom'
import { IoSettings } from 'react-icons/io5'
import routes from '@renderer/routes'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { applyTheme, setNativeTheme, setTitleBarOverlay } from '@renderer/utils/ipc'
import { platform } from '@renderer/utils/init'
import { TitleBarOverlayOptions } from 'electron'
import { useTranslation } from 'react-i18next'

let navigate: NavigateFunction

const SiderContent = lazy(() => import('@renderer/components/sider/sider-content'))
const UpdaterButton = lazy(() => import('@renderer/components/updater/updater-button'))

const SIDER_WIDTH = 250

const App: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig } = useAppConfig()
  const { appTheme = 'system', useWindowFrame = false } = appConfig || {}
  const tourInitialized = useRef(false)
  const { setTheme, systemTheme } = useTheme()
  navigate = useNavigate()
  const location = useLocation()
  const page = useRoutes(routes)

  const setTitlebar = useCallback((): void => {
    if (!useWindowFrame && platform !== 'darwin') {
      const options = { height: 48 } as TitleBarOverlayOptions
      try {
        options.color = window.getComputedStyle(document.documentElement).backgroundColor
        options.symbolColor = window.getComputedStyle(document.documentElement).color
        setTitleBarOverlay(options)
      } catch {
        // ignore
      }
    }
  }, [useWindowFrame])

  useEffect(() => {
    if (!tourInitialized.current) {
      tourInitialized.current = true
      if (!window.localStorage.getItem('tourShown')) {
        void import('@renderer/utils/tour')
          .then(({ createTourDriver, startTourIfNeeded }) => {
            createTourDriver(t, navigate)
            startTourIfNeeded()
          })
          .catch((error: unknown) => {
            console.error('Failed to load the application tour', error)
          })
      }
    }
  }, [t])

  useEffect(() => {
    setTheme(appTheme)
    let cancelled = false
    let frameId: number | undefined

    void setNativeTheme(appTheme)
      .catch(() => {})
      .finally(() => {
        frameId = window.requestAnimationFrame(() => {
          if (!cancelled) setTitlebar()
        })
      })

    return () => {
      cancelled = true
      if (frameId !== undefined) window.cancelAnimationFrame(frameId)
    }
  }, [appTheme, systemTheme, setTheme, setTitlebar])

  useEffect(() => {
    applyTheme('default.css').then(() => {
      setTitlebar()
    })
  }, [setTitlebar])

  return (
    <div className="w-full h-screen flex bg-background text-foreground">
      <div
        style={{ width: `${SIDER_WIDTH}px` }}
        className="side h-full overflow-y-auto no-scrollbar shrink-0"
      >
        <div className="app-drag sticky top-0 z-40 backdrop-blur bg-transparent h-12.25">
          <div
            className={`flex justify-between p-2 ${!useWindowFrame && platform === 'darwin' ? 'ml-15' : ''}`}
          >
            <div className="flex ml-1 min-w-0 items-center gap-2">
              <h3 className="text-lg font-bold leading-8">Clash Lite</h3>
              <Suspense fallback={null}>
                <UpdaterButton />
              </Suspense>
            </div>
            <div className="flex items-center gap-1 app-nodrag">
              <button
                type="button"
                aria-label={t('settings.title')}
                aria-current={location.pathname.includes('/settings') ? 'page' : undefined}
                className={`app-nodrag inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-colors ${
                  location.pathname.includes('/settings')
                    ? 'bg-primary text-primary-foreground'
                    : 'text-foreground hover:bg-default'
                }`}
                onClick={() => {
                  navigate('/settings')
                }}
              >
                <IoSettings className="text-[20px]" />
              </button>
            </div>
          </div>
        </div>
        <Suspense
          fallback={<div className="mx-2 mt-2 h-[calc(100%-3.5rem)] animate-pulse bg-content1" />}
        >
          <SiderContent />
        </Suspense>
      </div>
      <div className="h-full w-px shrink-0 bg-divider" aria-hidden="true" />
      <div
        style={{ width: `calc(100% - ${SIDER_WIDTH + 1}px)` }}
        className="main grow h-full overflow-y-auto"
      >
        <Suspense
          fallback={<div className="h-full w-full animate-pulse bg-content1" aria-busy="true" />}
        >
          {page}
        </Suspense>
      </div>
    </div>
  )
}

export default App
