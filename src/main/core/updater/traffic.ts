// One entry per second. Gaps, duplicate frames or sleep cannot synthesize idle time.
export class TrafficWindow {
  private samples = new Float64Array(180)
  private count = 0
  private next = 0
  private second = -1

  reset(): void {
    this.count = 0
    this.next = 0
    this.second = -1
  }

  record(up: number, down: number, now = Date.now()): void {
    if (!Number.isFinite(up) || !Number.isFinite(down) || up < 0 || down < 0) return this.reset()
    const second = Math.floor(now / 1000)
    if (second === this.second) {
      const index = (this.next + 179) % 180
      this.samples[index] = Math.max(this.samples[index], up + down)
      return
    }
    // Tolerate one timer-boundary wobble between adjacent seconds, never a stale stream.
    if (second < this.second || second - this.second > 2) this.reset()
    this.second = second
    this.samples[this.next] = up + down
    this.next = (this.next + 1) % 180
    this.count = Math.min(this.count + 1, 180)
  }

  quiet(relaxed: boolean, now = Date.now()): boolean {
    const seconds = relaxed ? 120 : 180
    const limit = (relaxed ? 32 : 16) * 1024
    const age = Math.floor(now / 1000) - this.second
    if (age < 0 || age > 2 || this.count < seconds) return false
    let total = 0
    for (let i = 0; i < seconds; i++) {
      const rate = this.samples[(this.next + 179 - i) % 180]
      if (i < 60 && rate >= 128 * 1024) return false
      total += rate
    }
    return total < seconds * limit
  }
}

export const coreTraffic = new TrafficWindow()
