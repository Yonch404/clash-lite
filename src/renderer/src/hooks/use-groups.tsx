import React, { createContext, useContext, ReactNode } from 'react'
import useSWR from 'swr'
import { isCoreReady, mihomoGroupSummaries } from '@renderer/utils/ipc'

interface GroupsContextType {
  groups: IMihomoMixedGroupSummary[] | undefined
  coreReady: boolean
  mutate: () => void
  updateGroups: (groups: IMihomoMixedGroupSummary[]) => void
}

const GroupsContext = createContext<GroupsContextType | undefined>(undefined)

function latestDelay(history: IMihomoHistory[]): number | undefined {
  return history[history.length - 1]?.delay
}

function isSameGroupSummary(
  previous: IMihomoMixedGroupSummary,
  next: IMihomoMixedGroupSummary
): boolean {
  return (
    previous.alive === next.alive &&
    previous.allCount === next.allCount &&
    previous.expectedStatus === next.expectedStatus &&
    previous.hidden === next.hidden &&
    previous.icon === next.icon &&
    previous.name === next.name &&
    previous.now === next.now &&
    previous.testUrl === next.testUrl &&
    previous.tfo === next.tfo &&
    previous.type === next.type &&
    previous.udp === next.udp &&
    previous.xudp === next.xudp &&
    latestDelay(previous.history) === latestDelay(next.history)
  )
}

function mergeGroupSummaries(
  previous: IMihomoMixedGroupSummary[] | undefined,
  next: IMihomoMixedGroupSummary[]
): IMihomoMixedGroupSummary[] {
  if (!previous) return next

  const previousByName = new Map(previous.map((group) => [group.name, group]))
  let changed = previous.length !== next.length
  const merged = next.map((group, index) => {
    const previousGroup = previousByName.get(group.name)
    if (previousGroup && isSameGroupSummary(previousGroup, group)) {
      if (previousGroup !== previous[index]) {
        changed = true
      }
      return previousGroup
    }

    changed = true
    return group
  })

  return changed ? merged : previous
}

export const GroupsProvider: React.FC<{
  children: ReactNode
  initialCoreReady?: boolean
}> = ({ children, initialCoreReady = false }) => {
  const [coreReady, setCoreReady] = React.useState(initialCoreReady)
  const groupsRef = React.useRef<IMihomoMixedGroupSummary[] | undefined>(undefined)
  const fetchGroups = React.useCallback(async () => {
    const groups = mergeGroupSummaries(groupsRef.current, await mihomoGroupSummaries())
    groupsRef.current = groups
    return groups
  }, [])
  const { data: groups, mutate } = useSWR<IMihomoMixedGroupSummary[]>(
    coreReady ? 'mihomoGroupSummaries' : null,
    fetchGroups,
    {
      errorRetryInterval: 1000,
      errorRetryCount: 3,
      refreshInterval: 30000,
      dedupingInterval: 0,
      keepPreviousData: true,
      revalidateOnFocus: false
    }
  )

  const refreshGroups = React.useCallback((): void => {
    void mutate()
  }, [mutate])

  const updateGroups = React.useCallback(
    (nextGroups: IMihomoMixedGroupSummary[]): void => {
      const mergedGroups = mergeGroupSummaries(groupsRef.current, nextGroups)
      groupsRef.current = mergedGroups
      void mutate(mergedGroups, { revalidate: false })
    },
    [mutate]
  )

  React.useEffect(() => {
    let disposed = false
    const handler = (): void => {
      setCoreReady(true)
    }

    window.electron.ipcRenderer.on('core-started', handler)
    void isCoreReady()
      .then((ready) => {
        if (!disposed) setCoreReady(ready)
      })
      .catch(() => {})

    return (): void => {
      disposed = true
      window.electron.ipcRenderer.removeListener('core-started', handler)
    }
  }, [])

  React.useEffect(() => {
    groupsRef.current = groups
  }, [groups])

  React.useEffect(() => {
    const handler = (): void => {
      refreshGroups()
    }
    window.electron.ipcRenderer.on('groupsUpdated', handler)
    return (): void => {
      window.electron.ipcRenderer.removeListener('groupsUpdated', handler)
    }
  }, [refreshGroups])

  return (
    <GroupsContext.Provider value={{ groups, coreReady, mutate: refreshGroups, updateGroups }}>
      {children}
    </GroupsContext.Provider>
  )
}

export const useGroups = (): GroupsContextType => {
  const context = useContext(GroupsContext)
  if (context === undefined) {
    throw new Error('useGroups must be used within an GroupsProvider')
  }
  return context
}
