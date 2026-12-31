import { AsyncLocalStorage } from 'async_hooks'
import { randomUUID } from 'crypto'
import { rename, rm, writeFile } from 'fs/promises'

export function createQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail = Promise.resolve()
  return (task) => {
    const result = tail.then(task)
    tail = result.then(
      () => {},
      () => {}
    )
    return result
  }
}

const enqueue = createQueue()
const context = new AsyncLocalStorage<{ active: boolean }>()

// 配置生成和备份恢复会嵌套读取配置，复用当前操作，避免等待自身。
export function withConfigLock<T>(task: () => Promise<T>): Promise<T> {
  if (context.getStore()?.active) return task()
  return enqueue(async () => {
    const scope = { active: true }
    try {
      return await context.run(scope, task)
    } finally {
      scope.active = false
    }
  })
}

export async function atomicWrite(file: string, content: string): Promise<void> {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, content, { mode: 0o600, flag: 'wx', flush: true })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}
