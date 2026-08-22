import React, { Suspense, use } from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import { ThemeProvider as NextThemesProvider } from 'next-themes'
import { HeroUIProvider } from '@heroui/react'
import { platform } from '@renderer/utils/init'
import '@renderer/assets/main.css'
import 'flag-icons/css/flag-icons.min.css'
import App from '@renderer/App'
import BaseErrorBoundary from './components/base/base-error-boundary'
import { openDevTools, quitApp } from './utils/ipc'
import { AppConfigProvider } from './hooks/use-app-config'
import { ControledMihomoConfigProvider } from './hooks/use-controled-mihomo-config'
import { ProfileConfigProvider } from './hooks/use-profile-config'
import { GroupsProvider } from './hooks/use-groups'
import { ToastProvider } from './components/base/toast'
import { rendererBootstrapPromise } from './i18n'

let F12Count = 0

document.addEventListener('keydown', (e) => {
  if (platform !== 'darwin' && e.ctrlKey && e.key === 'q') {
    e.preventDefault()
    quitApp()
  }
  if (platform === 'darwin' && e.metaKey && e.key === 'q') {
    e.preventDefault()
    quitApp()
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    window.close()
  }
  if (e.key === 'F12') {
    e.preventDefault()
    F12Count++
    if (F12Count >= 5) {
      openDevTools()
      F12Count = 0
    }
  }
})

const StartupShell: React.FC = () => (
  <div className="flex h-screen w-full items-center justify-center bg-background" aria-busy="true">
    <div
      className="h-8 w-8 animate-spin rounded-full border-2 border-default-300 border-t-primary"
      role="status"
      aria-label="Clash Lite"
    />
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
