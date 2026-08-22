import { getRendererBootstrapState } from './utils/ipc'

function resolveInitialTheme(theme: AppTheme): 'light' | 'dark' {
  if (theme !== 'system') return theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyInitialTheme(theme: AppTheme): void {
  const resolvedTheme = resolveInitialTheme(theme)
  try {
    window.localStorage.setItem('theme', theme)
  } catch {
    // The document class below is sufficient when storage is unavailable.
  }
  document.documentElement.classList.remove('light', 'dark')
  document.documentElement.classList.add(resolvedTheme)
}

export const rendererBootstrapStatePromise = getRendererBootstrapState().then((bootstrap) => {
  applyInitialTheme(bootstrap.appConfig.appTheme)
  return bootstrap
})
