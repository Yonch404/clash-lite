// Normal configuration operations retain their own queues. Only an actual binary
// update is exclusive. Never hold the configuration lock across a restart.
let mutations = 0
let updating: Promise<void> | undefined

export function canEnterUpdate(): boolean {
  return !mutations && !updating
}

export function exclusiveUpdate(install: () => Promise<void>): Promise<void> {
  if (updating) return updating
  if (mutations) throw new Error('Core configuration is busy')
  updating = install().finally(() => {
    updating = undefined
  })
  return updating
}

export async function withStableCore<T>(task: () => Promise<T>): Promise<T> {
  while (updating) await updating.catch(() => {})
  mutations++
  try {
    return await task()
  } finally {
    mutations--
  }
}
