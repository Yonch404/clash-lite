import { registerHooks } from 'node:module'

// Scope replacements to main-process imports. Never load native proxy or elevation helpers.
export function mockMain(modules) {
  globalThis.testModules = modules
  registerHooks({
    resolve(key, context, next) {
      if (!context.parentURL?.includes('/src/main/') || !Object.hasOwn(modules, key))
        return next(key, context)
      const code = Object.keys(modules[key])
        .map((name) => {
          const ref = 'globalThis.testModules[' + JSON.stringify(key) + '].' + name
          return name === 'default' ? 'export default ' + ref : 'export const ' + name + '=' + ref
        })
        .join(';')
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) }
    }
  })
}
