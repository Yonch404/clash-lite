import emojiFontUrl from '@renderer/assets/NotoColorEmoji.ttf?url'

const EMOJI_FONT_FAMILY = 'Noto Color Emoji'
let emojiFontPromise: Promise<void> | null = null

function loadEmojiFont(): Promise<void> {
  if (emojiFontPromise) return emojiFontPromise

  emojiFontPromise = new FontFace(EMOJI_FONT_FAMILY, `url("${emojiFontUrl}")`, {
    display: 'swap'
  })
    .load()
    .then((font) => {
      document.fonts.add(font)
      document.documentElement.classList.add('emoji-font-ready')
    })
    .catch(() => {})

  return emojiFontPromise
}

export function scheduleEmojiFontLoad(): void {
  const startLoading = (): void => {
    void loadEmojiFont()
  }
  const requestIdle = (
    window as Window & {
      requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number
    }
  ).requestIdleCallback

  if (requestIdle) {
    requestIdle.call(window, startLoading, { timeout: 1500 })
  } else {
    window.setTimeout(startLoading, 500)
  }
}
