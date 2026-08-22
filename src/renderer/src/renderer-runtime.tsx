import React, { Suspense, use } from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import { ThemeProvider as NextThemesProvider } from 'next-themes'
import { HeroUIProvider } from '@heroui/system'
import { platform } from '@renderer/utils/init'
import '@renderer/assets/main.css'
import App from '@renderer/App'
import BaseErrorBoundary from './components/base/base-error-boundary'
import { openDevTools, quitApp } from './utils/ipc'
import { AppConfigProvider } from './hooks/use-app-config'
import { ControledMihomoConfigProvider } from './hooks/use-controled-mihomo-config'
import { ProfileConfigProvider } from './hooks/use-profile-config'
import { GroupsProvider } from './hooks/use-groups'
import { ToastProvider } from './components/base/toast'
import { rendererBootstrapPromise } from './i18n'
import { scheduleEmojiFontLoad } from './utils/emoji-font'

let F12Count = 0

document.addEventListener('keydown', (event) => {
  if (platform !== 'darwin' && event.ctrlKey && event.key === 'q') {
    event.preventDefault()
    quitApp()
  }
  if (platform === 'darwin' && event.metaKey && event.key === 'q') {
    event.preventDefault()
    quitApp()
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    window.close()
  }
  if (event.key === 'F12') {
    event.preventDefault()
    F12Count++
    if (F12Count >= 5) {
      openDevTools()
      F12Count = 0
    }
  }
})

const StartupShell: React.FC = () => (
  <div className="startup-shell" aria-busy="true">
    <div className="startup-spinner" role="status" aria-label="Clash Lite" />
  </div>
)

const BootstrapApp: React.FC = () => {
  const bootstrap = use(rendererBootstrapPromise)

  return (
    <HashRouter>
      <AppConfigProvider initialConfig={bootstrap.appConfig}>
        <ControledMihomoConfigProvider initialConfig={bootstrap.controledMihomoConfig}>
          <ProfileConfigProvider initialConfig={bootstrap.profileConfig}>
            <GroupsProvider initialCoreReady={bootstrap.coreReady}>
              <ToastProvider>
                <App />
              </ToastProvider>
            </GroupsProvider>
          </ProfileConfigProvider>
        </ControledMihomoConfigProvider>
      </AppConfigProvider>
    </HashRouter>
  )
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <HeroUIProvider>
      <NextThemesProvider attribute="class" enableSystem defaultTheme="system">
        <BaseErrorBoundary>
          <Suspense fallback={<StartupShell />}>
            <BootstrapApp />
          </Suspense>
        </BaseErrorBoundary>
      </NextThemesProvider>
    </HeroUIProvider>
  </React.StrictMode>
)

scheduleEmojiFontLoad()
