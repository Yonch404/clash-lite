import { rendererBootstrapStatePromise } from './bootstrap'

void rendererBootstrapStatePromise.catch(() => {})

let runtimeLoadStarted = false

function showRuntimeLoadError(): void {
  const root = document.getElementById('root')
  if (!root) return

  root.innerHTML = `
    <div class="startup-shell">
      <div class="startup-error" role="alert">
        <strong>Clash Lite failed to start</strong>
        <button class="startup-retry" type="button">Retry</button>
      </div>
    </div>
  `
  root.querySelector<HTMLButtonElement>('.startup-retry')?.addEventListener('click', () => {
    window.location.reload()
  })
}

function loadRendererRuntime(): void {
  if (runtimeLoadStarted) return
  runtimeLoadStarted = true

  void import('./renderer-runtime').catch((error: unknown) => {
    console.error('Failed to load the renderer runtime', error)
    showRuntimeLoadError()
  })
}

const runtimeLoadFallback = window.setTimeout(loadRendererRuntime, 50)

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    window.clearTimeout(runtimeLoadFallback)
    loadRendererRuntime()
  })
})
