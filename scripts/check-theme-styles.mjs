import { readFile } from 'fs/promises'
import postcss from 'postcss'

const indexHtml = await readFile('src/renderer/index.html', 'utf8')
const mainCss = await readFile('src/renderer/src/assets/main.css', 'utf8')
const appSource = await readFile('src/renderer/src/App.tsx', 'utf8')

const inlineStyle = indexHtml.match(/<style>([\s\S]*?)<\/style>/)?.[1]
if (!inlineStyle) {
  throw new Error('Renderer startup styles are missing')
}

const startupCss = postcss.parse(inlineStyle)
const persistentBodyBackgrounds = []

startupCss.walkRules((rule) => {
  const targetsBody = rule.selectors?.some((selector) => selector.trim() === 'body')
  if (!targetsBody) return

  rule.walkDecls(/^background(?:-color)?$/, (declaration) => {
    persistentBodyBackgrounds.push(declaration.toString())
  })
})

if (persistentBodyBackgrounds.length > 0) {
  throw new Error(
    `Startup CSS must not leave a persistent body background: ${persistentBodyBackgrounds.join(', ')}`
  )
}

let startupShellHasBackground = false
startupCss.walkRules('.startup-shell', (rule) => {
  rule.walkDecls(/^background(?:-color)?$/, () => {
    startupShellHasBackground = true
  })
})

if (!startupShellHasBackground) {
  throw new Error('The startup shell must paint its own temporary background')
}

const runtimeCss = postcss.parse(mainCss)
let runtimeBodyUsesThemeBackground = false

runtimeCss.walkRules((rule) => {
  const targetsBody = rule.selectors?.some((selector) => selector.trim() === 'body')
  if (!targetsBody) return

  rule.walkDecls('background-color', (declaration) => {
    if (declaration.value.includes('--heroui-background')) {
      runtimeBodyUsesThemeBackground = true
    }
  })
})

if (!runtimeBodyUsesThemeBackground) {
  throw new Error('Runtime body background must use the HeroUI background token')
}

if (mainCss.includes('@media (prefers-color-scheme:')) {
  throw new Error('Runtime styles must follow the active .light/.dark theme classes')
}

if (!/h-screen[^"']*bg-background|bg-background[^"']*h-screen/.test(appSource)) {
  throw new Error('The application root must paint the HeroUI background explicitly')
}

console.log('Theme style invariants passed')
