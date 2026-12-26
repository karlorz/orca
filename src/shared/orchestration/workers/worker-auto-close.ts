/** Kept open, or temporary with the host's deadline (null while it runs or works again); the host
 *  answers null when nothing closes it. Hosts without orchestration.worker-keep-open.v1 lack the method. */
export type WorkerAutoCloseState =
  | { kept: true; automation?: true; saved?: false }
  | { kept: false; closesAt: string | null; boundTo?: BoundWorker; automation?: true }

/** On a terminal that closes with a worker: that worker, by its pane and the name its record has.
 *  Older hosts omit it. */
export type BoundWorker = {
  paneKey: string
  worktreeId: string | null
  name: string | null
  /** The agent the worker started with, for its icon once its tab is gone. */
  agent: string | null
}

export function readWorkerAutoCloseReply(result: unknown): WorkerAutoCloseState | null {
  if (typeof result !== 'object' || result === null || !('autoClose' in result)) {
    return null
  }
  const state = result.autoClose
  if (typeof state !== 'object' || state === null || !('kept' in state)) {
    return null
  }
  const automation = 'automation' in state && state.automation === true
  if (state.kept === true) {
    const unsaved = 'saved' in state && state.saved === false
    return {
      kept: true,
      ...(automation ? { automation: true as const } : {}),
      ...(unsaved ? { saved: false as const } : {})
    }
  }
  const closesAt = 'closesAt' in state ? state.closesAt : null
  const boundTo = 'boundTo' in state ? readBoundWorker(state.boundTo) : null
  return {
    kept: false,
    closesAt: typeof closesAt === 'string' ? closesAt : null,
    ...(boundTo ? { boundTo } : {}),
    ...(automation ? { automation: true as const } : {})
  }
}

function readBoundWorker(value: unknown): BoundWorker | null {
  if (typeof value !== 'object' || value === null || !('paneKey' in value)) {
    return null
  }
  const { paneKey } = value
  const worktreeId = 'worktreeId' in value ? value.worktreeId : null
  const name = 'name' in value ? value.name : null
  const agent = 'agent' in value ? value.agent : null
  return typeof paneKey === 'string'
    ? {
        paneKey,
        worktreeId: typeof worktreeId === 'string' ? worktreeId : null,
        name: typeof name === 'string' ? name : null,
        agent: typeof agent === 'string' ? agent : null
      }
    : null
}

/** How long after a temporary worker finishes its host closes it; the banner's copy and progress follow it. */
export const WORKER_AUTO_CLOSE_GRACE_MS = 2 * 60_000

/** m:ss until the host's deadline, never below 0:00. */
export function formatWorkerAutoCloseCountdown(closesAt: string, nowMs: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(closesAt) - nowMs) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

// A temporary worker is re-read to follow its finish and follow-ups; its countdown ticks locally. Kept,
// unanswered and not-yet-temporary states are re-read rarely, so another client's change or a turned-on setting shows.
const TEMPORARY_POLL_MS = 15_000
const SETTLED_POLL_MS = 60_000

export function workerAutoClosePollIntervalMs(state: WorkerAutoCloseState | null): number {
  return state && (!state.kept || state.saved === false) ? TEMPORARY_POLL_MS : SETTLED_POLL_MS
}

/** Reads now and again until the returned stop is called. */
export function pollWorkerAutoClose(
  read: () => Promise<WorkerAutoCloseState | null>,
  onState: (state: WorkerAutoCloseState | null) => void,
  initialDelayMs = 0
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const poll = (): void => {
    void read().then((state) => {
      if (!stopped) {
        onState(state)
        timer = setTimeout(poll, workerAutoClosePollIntervalMs(state))
      }
    })
  }
  if (initialDelayMs > 0) {
    timer = setTimeout(poll, initialDelayMs)
  } else {
    poll()
  }
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

type PublicationOrder = {
  retired: boolean
  barrier: number
  nextMutationOrder: number
  nextReadSeq: number
  appliedReadSeq: number
}

type ReadTicket = {
  key: string
  entry: PublicationOrder
  barrier: number
  readSeq: number
}

// One state per worker for every surface showing it, so a reply from the tab menu reaches the strip.
const published = new Map<string, WorkerAutoCloseState | null>()
const listeners = new Map<string, Set<() => void>>()
const orderByKey = new Map<string, PublicationOrder>()

function emitPublished(key: string, state: WorkerAutoCloseState | null): void {
  const subscribed = listeners.get(key)
  if (subscribed) {
    published.set(key, state)
    subscribed.forEach((listener) => listener())
  }
}

function activeOrder(key: string, entry: PublicationOrder): boolean {
  return !entry.retired && orderByKey.get(key) === entry
}

function beginWorkerAutoCloseRead(key: string): ReadTicket | null {
  const entry = orderByKey.get(key)
  if (!entry || entry.retired) {
    return null
  }
  entry.nextReadSeq += 1
  return { key, entry, barrier: entry.barrier, readSeq: entry.nextReadSeq }
}

// A read publishes only if no mutation, direct write or newer read superseded it in this lifetime.
function publishWorkerAutoCloseRead(
  ticket: ReadTicket | null,
  state: WorkerAutoCloseState | null
): boolean {
  if (
    !ticket ||
    !activeOrder(ticket.key, ticket.entry) ||
    ticket.barrier !== ticket.entry.barrier ||
    ticket.readSeq < ticket.entry.appliedReadSeq
  ) {
    return false
  }
  ticket.entry.appliedReadSeq = ticket.readSeq
  emitPublished(ticket.key, state)
  return true
}

export function publishWorkerAutoClose(key: string, state: WorkerAutoCloseState | null): void {
  const entry = orderByKey.get(key)
  if (entry) {
    entry.barrier += 1
  }
  emitPublished(key, state)
}

/** Polls on the same cadence as pollWorkerAutoClose, publishing only non-superseded reads. */
export function pollPublishedWorkerAutoClose(
  key: string,
  read: () => Promise<WorkerAutoCloseState | null>,
  initialDelayMs = 0
): () => void {
  // pollWorkerAutoClose runs its reads sequentially, so one slot per poller never overlaps.
  let ticket: ReadTicket | null = null
  return pollWorkerAutoClose(
    () => {
      ticket = beginWorkerAutoCloseRead(key)
      return read()
    },
    (state) => {
      publishWorkerAutoCloseRead(ticket, state)
    },
    initialDelayMs
  )
}

/** Publishes a host write reply only while it is the latest-started mutation in this subscription
 *  lifetime; on rejection, refreshes through an ordered host read before rethrowing the error. */
export function mutatePublishedWorkerAutoClose(
  key: string,
  write: () => Promise<WorkerAutoCloseState | null>,
  readAfterFailure: () => Promise<WorkerAutoCloseState | null>
): Promise<WorkerAutoCloseState | null> {
  const entry = orderByKey.get(key) ?? null
  if (entry) {
    entry.barrier += 1
    entry.nextMutationOrder += 1
  }
  const order = entry ? entry.nextMutationOrder : 0
  const isLatest = (): boolean =>
    entry !== null && activeOrder(key, entry) && order === entry.nextMutationOrder
  return write().then(
    (state) => {
      if (entry) {
        entry.barrier += 1
      }
      if (isLatest()) {
        emitPublished(key, state)
      }
      return state
    },
    (error: unknown) => {
      if (entry) {
        entry.barrier += 1
      }
      if (!entry || !isLatest()) {
        throw error
      }
      const ticket = beginWorkerAutoCloseRead(key)
      return readAfterFailure().then(
        (state): never => {
          publishWorkerAutoCloseRead(ticket, state)
          throw error
        },
        (): never => {
          throw error
        }
      )
    }
  )
}

export function readPublishedWorkerAutoClose(key: string | null): WorkerAutoCloseState | null {
  return key === null ? null : (published.get(key) ?? null)
}

function ensureOrder(key: string): PublicationOrder {
  const existing = orderByKey.get(key)
  if (existing && listeners.has(key)) {
    return existing
  }
  const entry: PublicationOrder = {
    retired: false,
    barrier: 0,
    nextMutationOrder: 0,
    nextReadSeq: 0,
    appliedReadSeq: 0
  }
  orderByKey.set(key, entry)
  return entry
}

export function subscribeWorkerAutoClose(key: string | null, listener: () => void): () => void {
  if (key === null) {
    return () => {}
  }
  const subscribed = listeners.get(key) ?? new Set<() => void>()
  const entry = ensureOrder(key)
  listeners.set(key, subscribed)
  subscribed.add(listener)
  return () => {
    if (listeners.get(key) !== subscribed) {
      return
    }
    subscribed.delete(listener)
    if (subscribed.size === 0) {
      listeners.delete(key)
      published.delete(key)
      entry.retired = true
      if (orderByKey.get(key) === entry) {
        orderByKey.delete(key)
      }
    }
  }
}
