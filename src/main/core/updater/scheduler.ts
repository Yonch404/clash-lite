import { assessment, checkInterval, day, minute, retryDelay } from './policy'
import { CorePermissionRequired, IncompatibleCore } from './recovery'
import { initialState, observeVersion, type UpdateState } from './state'

interface SchedulerOptions {
  read: () => Promise<UpdateState>
  write: (state: UpdateState) => Promise<void>
  available: () => boolean
  window: (since: number) => 'wait' | 'idle' | 'force'
  check: () => Promise<{ current: string; latest: string; proxyPort?: number }>
  install: (target: string, manual: boolean, proxyPort?: number) => Promise<void>
  notify: (reason: 'deadline' | 'permission', target: string) => void
  changed: () => void
  log: (error: unknown) => void
}

type Result = 'updated' | 'latest' | 'waiting'

export class CoreUpdateScheduler {
  private state?: UpdateState
  private timer?: NodeJS.Timeout
  private running?: Promise<Result>
  private manual = false
  private active = false
  private suspended = false
  private earliest = 0
  private warning?: { target: string; due: number }
  private phase: 'checking' | 'installing' | 'idle' = 'idle'

  constructor(private readonly options: SchedulerOptions) {}

  status(): ICoreUpdateStatus {
    return {
      phase: this.phase,
      pendingVersion: this.state?.pendingVersion,
      needsPermission: this.state?.needsPermission ?? false
    }
  }

  async loadStatus(): Promise<ICoreUpdateStatus> {
    await this.load()
    return this.status()
  }

  private async load(): Promise<UpdateState> {
    if (!this.state) {
      const state = await this.options.read()
      this.state ??= state
    }
    return this.state
  }

  start(coldStart = false): void {
    if (this.active) return
    this.active = true
    const started = Date.now()
    this.earliest = started + Math.floor((5 + Math.random() * 5) * minute)
    this.schedule()
    // A previously confirmed overdue release must also reach short sessions.
    // Avoid doing this when taking over a detached, possibly busy proxy.
    if (coldStart)
      void this.load()
        .then((state) => {
          if (
            state.pendingSince &&
            started - state.pendingSince >= 7 * day &&
            this.active &&
            !this.suspended
          ) {
            this.earliest = started + 30000
            this.schedule()
          }
        })
        .catch(this.options.log)
  }

  stop(): void {
    this.active = false
    this.warning = undefined
    clearTimeout(this.timer)
  }

  suspend(): void {
    this.suspended = true
    this.warning = undefined
    clearTimeout(this.timer)
  }

  resume(): void {
    this.suspended = false
    this.earliest = Date.now() + assessment
    this.schedule()
  }

  private schedule(): void {
    clearTimeout(this.timer)
    if (!this.active || this.suspended || this.running) return
    const now = Date.now()
    const state = this.state
    let next = now + assessment
    if (this.warning) next = this.warning.due
    else if (
      state &&
      !state.pendingVersion &&
      state.lastCheckedAt > 0 &&
      state.lastCheckedAt <= now
    )
      next = state.lastCheckedAt + checkInterval
    if (state?.nextRetryAt) next = state.nextRetryAt
    if (next <= now) next = now + assessment
    // Respect a saved successful check, but don't delay an overdue check another cycle.
    if (
      this.earliest > now &&
      (!state || state.pendingVersion || state.lastCheckedAt + checkInterval <= now)
    )
      next = Math.max(this.earliest, state?.nextRetryAt ?? 0)
    this.timer = setTimeout(
      () => void this.run().catch(this.options.log),
      Math.max(1000, this.earliest - now, next - now)
    )
    this.timer.unref()
  }

  run(manual = false): Promise<Result> {
    if (manual) this.manual = true
    if (this.running) return this.running
    clearTimeout(this.timer)
    this.running = this.evaluate().finally(() => {
      this.running = undefined
      this.manual = false
      this.phase = 'idle'
      this.schedule()
      this.options.changed()
    })
    return this.running
  }

  private available(): boolean {
    return (
      this.active &&
      !this.suspended &&
      (this.manual || Date.now() >= this.earliest) &&
      this.options.available()
    )
  }

  private async save(state: UpdateState): Promise<void> {
    await this.options.write(state)
    this.state = state
    this.options.changed()
  }

  private async evaluate(): Promise<Result> {
    const previous = await this.load()
    if (!this.available()) {
      this.warning = undefined
      return 'waiting'
    }
    const now = Date.now()
    const blocked = (s: UpdateState): boolean =>
      !!s.blockedVersion && s.blockedVersion === s.pendingVersion && s.blockedUntil > Date.now()
    if (!this.manual) {
      if (now < previous.nextRetryAt) return 'waiting'
      const due =
        !!previous.nextRetryAt ||
        !previous.lastCheckedAt ||
        now < previous.lastCheckedAt ||
        now - previous.lastCheckedAt >= checkInterval
      if (
        !due &&
        (!previous.pendingVersion ||
          blocked(previous) ||
          this.options.window(previous.pendingSince) === 'wait')
      )
        return 'waiting'
    }

    this.phase = 'checking'
    this.options.changed()
    let state = previous
    try {
      const { current, latest, proxyPort } = await this.options.check()
      if (!this.available()) return 'waiting'
      state = observeVersion(previous, current, latest, Date.now())
      await this.save(state)
      const target = state.pendingVersion
      if (!target) {
        this.warning = undefined
        return 'latest'
      }
      if (!this.manual) {
        if (blocked(state)) return 'waiting'
        const window = this.options.window(state.pendingSince)
        if (window === 'wait') return 'waiting'
        if (window === 'force') {
          if (this.warning?.target !== target) {
            this.options.notify('deadline', target)
            this.warning = { target, due: Date.now() + minute }
            return 'waiting'
          }
          if (this.warning.due > Date.now()) return 'waiting'
        }
      }
      if (!this.available()) return 'waiting'
      this.warning = undefined
      this.phase = 'installing'
      this.options.changed()
      await this.options.install(target, this.manual, proxyPort)
      await this.save({
        ...initialState(),
        lastCheckedAt: Date.now(),
        lastSuccessfulUpdateAt: Date.now()
      })
      return 'updated'
    } catch (error) {
      this.warning = undefined
      if (!this.active || this.suspended) throw error
      if (String((error as Error)?.message ?? error).includes('already using latest version')) {
        await this.save({
          ...initialState(),
          lastCheckedAt: Date.now(),
          lastSuccessfulUpdateAt: previous.lastSuccessfulUpdateAt
        })
        return 'latest'
      }
      const failures = Math.min(32, previous.failureCount + 1)
      const failure = {
        ...state,
        failureCount: failures,
        nextRetryAt: Date.now() + Math.round(retryDelay(failures))
      }
      if (error instanceof CorePermissionRequired && state.pendingVersion) {
        if (!state.needsPermission) this.options.notify('permission', state.pendingVersion)
        failure.needsPermission = true
      }
      if (error instanceof IncompatibleCore) {
        failure.blockedVersion = state.pendingVersion
        failure.blockedUntil = Date.now() + day
        failure.nextRetryAt = 0
      }
      await this.save(failure)
      throw error
    }
  }
}
