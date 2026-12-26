import { afterEach, expect, it } from 'vitest'
import {
  mutatePublishedWorkerAutoClose,
  pollPublishedWorkerAutoClose,
  readPublishedWorkerAutoClose,
  readWorkerAutoCloseReply,
  subscribeWorkerAutoClose,
  type WorkerAutoCloseState
} from './worker-auto-close'

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

it('preserves saved:false on kept automation state', () => {
  expect(
    readWorkerAutoCloseReply({
      autoClose: { kept: true, automation: true, saved: false }
    })
  ).toEqual({ kept: true, automation: true, saved: false })
})

it('omits saved on ordinary kept worker state', () => {
  expect(readWorkerAutoCloseReply({ autoClose: { kept: true } })).toEqual({ kept: true })
})

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const UNKEPT_BEFORE: WorkerAutoCloseState = {
  kept: false,
  closesAt: '2026-12-26T00:01:00.000Z'
}
const KEPT_ACK: WorkerAutoCloseState = { kept: true, automation: true }
const UNDO_ACK: WorkerAutoCloseState = {
  kept: false,
  closesAt: '2026-12-26T00:03:00.000Z'
}
const UNSAVED_RETRY: WorkerAutoCloseState = {
  kept: true,
  automation: true,
  saved: false
}

function readUnkept(): Promise<WorkerAutoCloseState | null> {
  return Promise.resolve(UNKEPT_BEFORE)
}

it('drops reads started before or during Keep that resolve after the Keep acknowledgement', async () => {
  const key = 'test-pre-keep-read'
  const unwatch = subscribeWorkerAutoClose(key, () => {})
  cleanups.push(unwatch)
  const preRead = deferred<WorkerAutoCloseState | null>()
  const midRead = deferred<WorkerAutoCloseState | null>()
  const keepWrite = deferred<WorkerAutoCloseState | null>()
  const stopPre = pollPublishedWorkerAutoClose(key, () => preRead.promise)
  cleanups.push(stopPre)
  const keepOp = mutatePublishedWorkerAutoClose(key, () => keepWrite.promise, readUnkept)
  const stopMid = pollPublishedWorkerAutoClose(key, () => midRead.promise)
  cleanups.push(stopMid)

  expect(readPublishedWorkerAutoClose(key)).toBeNull()
  keepWrite.resolve(KEPT_ACK)
  await expect(keepOp).resolves.toEqual({ kept: true, automation: true })
  expect(readPublishedWorkerAutoClose(key)).toEqual({ kept: true, automation: true })

  preRead.resolve(UNKEPT_BEFORE)
  await preRead.promise
  midRead.resolve(UNKEPT_BEFORE)
  await midRead.promise
  expect(readPublishedWorkerAutoClose(key)).toEqual({ kept: true, automation: true })

  stopPre()
  stopMid()
  unwatch()
  expect(readPublishedWorkerAutoClose(key)).toBeNull()
})

it('blocks a previous subscription lifetime mutation and in-flight fallback after same-key remount', async () => {
  const key = 'test-lifetime-remount'
  const unwatch1 = subscribeWorkerAutoClose(key, () => {})
  cleanups.push(unwatch1)
  const lateAckWrite = deferred<WorkerAutoCloseState | null>()
  const failedWrite = deferred<WorkerAutoCloseState | null>()
  const lateFallback = deferred<WorkerAutoCloseState | null>()
  const fallbackStarted = deferred<void>()
  const failure = new Error('persist failed')
  const oldAck = mutatePublishedWorkerAutoClose(key, () => lateAckWrite.promise, readUnkept)
  const oldFailed = mutatePublishedWorkerAutoClose(
    key,
    () => failedWrite.promise,
    () => {
      fallbackStarted.resolve(undefined)
      return lateFallback.promise
    }
  )
  const oldFailedExpect = expect(oldFailed).rejects.toBe(failure)
  failedWrite.reject(failure)
  await fallbackStarted.promise

  unwatch1()
  const unwatch2 = subscribeWorkerAutoClose(key, () => {})
  cleanups.push(unwatch2)
  const freshWrite = deferred<WorkerAutoCloseState | null>()
  const freshOp = mutatePublishedWorkerAutoClose(key, () => freshWrite.promise, readUnkept)
  freshWrite.resolve(KEPT_ACK)
  await freshOp
  expect(readPublishedWorkerAutoClose(key)).toEqual({ kept: true, automation: true })

  lateFallback.resolve(UNSAVED_RETRY)
  lateAckWrite.resolve(UNKEPT_BEFORE)
  await oldFailedExpect
  await expect(oldAck).resolves.toEqual({ kept: false, closesAt: '2026-12-26T00:01:00.000Z' })
  expect(readPublishedWorkerAutoClose(key)).toEqual({ kept: true, automation: true })

  unwatch2()
  expect(readPublishedWorkerAutoClose(key)).toBeNull()
})

it('keeps the newer undo reply over out-of-order Keep replies and pending-mutation reads', async () => {
  const key = 'test-out-of-order-mutations'
  const unwatch = subscribeWorkerAutoClose(key, () => {})
  cleanups.push(unwatch)
  const keepWrite = deferred<WorkerAutoCloseState | null>()
  const undoWrite = deferred<WorkerAutoCloseState | null>()
  const pendingRead = deferred<WorkerAutoCloseState | null>()
  const olderKeep = mutatePublishedWorkerAutoClose(key, () => keepWrite.promise, readUnkept)
  const undo = mutatePublishedWorkerAutoClose(key, () => undoWrite.promise, readUnkept)
  const stop = pollPublishedWorkerAutoClose(key, () => pendingRead.promise)
  cleanups.push(stop)

  undoWrite.resolve(UNDO_ACK)
  await expect(undo).resolves.toEqual(UNDO_ACK)
  expect(readPublishedWorkerAutoClose(key)).toEqual(UNDO_ACK)

  pendingRead.resolve(KEPT_ACK)
  await pendingRead.promise
  expect(readPublishedWorkerAutoClose(key)).toEqual(UNDO_ACK)

  keepWrite.resolve(KEPT_ACK)
  await expect(olderKeep).resolves.toEqual(KEPT_ACK)
  expect(readPublishedWorkerAutoClose(key)).toEqual(UNDO_ACK)

  stop()
  unwatch()
  expect(readPublishedWorkerAutoClose(key)).toBeNull()
})

it('publishes truthful saved:false Retry from an ordered fallback read on rejected Keep', async () => {
  const key = 'test-unsaved-retry-fallback'
  const unwatch = subscribeWorkerAutoClose(key, () => {})
  cleanups.push(unwatch)
  const keepWrite = deferred<WorkerAutoCloseState | null>()
  const fallbackRead = deferred<WorkerAutoCloseState | null>()
  const failure = new Error('disk full')
  const keepOp = mutatePublishedWorkerAutoClose(
    key,
    () => keepWrite.promise,
    () => fallbackRead.promise
  )

  const keepExpect = expect(keepOp).rejects.toBe(failure)
  keepWrite.reject(failure)
  expect(readPublishedWorkerAutoClose(key)).toBeNull()
  fallbackRead.resolve(UNSAVED_RETRY)
  await keepExpect
  expect(readPublishedWorkerAutoClose(key)).toEqual({ kept: true, automation: true, saved: false })

  unwatch()
  expect(readPublishedWorkerAutoClose(key)).toBeNull()
})
