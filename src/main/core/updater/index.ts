import { getUpdateHeaders, getUpdateResource } from '../../resolve/autoUpdater'
import { dataDir } from '../../utils/dirs'
import { upgradeCore } from '../manager'
import { mihomoVersion } from '../mihomoApi'
import { stateStore, observeVersion, initialState } from './state'
import { stableVersion, versionUrl } from './version'

export async function checkRelease(): Promise<{ current: string; latest: string }> {
  const { data } = await getUpdateResource<string>(versionUrl, {
    headers: getUpdateHeaders('text/plain'),
    responseType: 'text',
    timeout: 15000
  })
  return { current: stableVersion((await mihomoVersion()).version), latest: stableVersion(data) }
}

export async function manualCoreUpgrade(): Promise<void> {
  const store = stateStore(dataDir())
  const { current, latest } = await checkRelease()
  const state = observeVersion(await store.read(), current, latest, Date.now())
  await store.write(state)
  if (!state.pendingVersion) throw new Error('already using latest version')
  await upgradeCore(latest, true)
  await store.write({
    ...initialState(),
    lastCheckedAt: Date.now(),
    lastSuccessfulUpdateAt: Date.now()
  })
}
