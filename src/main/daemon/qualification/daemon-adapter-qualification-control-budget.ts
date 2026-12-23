import { performance } from 'node:perf_hooks'
import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export const CONTROL_CLEANUP_RESERVE_MS = 20_000

export class ControlBudget {
  private deadline: number
  private reserveMs = CONTROL_CLEANUP_RESERVE_MS

  beginCleanup(): void {
    this.reserveMs = 0
  }

  constructor(totalMs: number, private readonly now: () => number = () => performance.now()) {
    if (!Number.isSafeInteger(totalMs) || totalMs <= 0 || totalMs > 90_000) {
      throw new QualificationAdmissionError('control_deadline', 'control_deadline')
    }
    this.deadline = now() + totalMs
  }

  limitToWallExpiry(expiresAtUnixMs: number, nowUnixMs: number): void {
    const remaining = expiresAtUnixMs - nowUnixMs
    if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 90_000) {
      throw new QualificationAdmissionError('control_deadline', 'control_deadline')
    }
    this.deadline = Math.min(this.deadline, this.now() + remaining)
  }

  check(reserveMs = this.reserveMs): number {
    const remaining = Math.floor(this.deadline - this.now() - reserveMs)
    if (!Number.isSafeInteger(reserveMs) || reserveMs < 0 || remaining <= 0) {
      throw new QualificationAdmissionError('control_deadline', 'control_deadline')
    }
    return remaining
  }

  async within<T>(operation: Promise<T>, reserveMs = this.reserveMs, maxMs = 90_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const remaining = Math.min(this.check(reserveMs), maxMs)
      const value = await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new QualificationAdmissionError(
            'control_deadline', 'control_deadline'
          )), remaining)
        })
      ])
      this.check(reserveMs)
      return value
    } finally {
      if (timer) {
        clearTimeout(timer)
      }
    }
  }

  async pause(ms: number, reserveMs = this.reserveMs): Promise<void> {
    if (ms >= this.check(reserveMs)) {
      throw new QualificationAdmissionError('control_deadline', 'control_deadline')
    }
    await this.within(new Promise<void>((resolve) => setTimeout(resolve, ms)), reserveMs)
  }
}
