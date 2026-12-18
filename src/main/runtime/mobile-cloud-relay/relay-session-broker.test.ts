import { beforeEach, describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import type { OrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { RelayHostHelloAckMessage } from './control-channel/relay-control-protocol'
import type * as RelayHttpClientModule from './director/relay-http-client'

type FakeControl = {
  options: {
    onConnectionOpen(message: {
      connId: string
      connTicket: string
      kind: 'invite' | 'resume'
      relayDeviceId: string
      attachDeadlineMs: number
    }): void
    onDrain(message: { type: 'drain'; graceMs: number; recovery: 'resolve-director' }): void
    onClose(code: number): void
    previousGeneration?: number
    controlResumeSecret?: string
  }
  connect: ReturnType<typeof vi.fn>
  closeNow: ReturnType<typeof vi.fn>
  refreshAuthorization: ReturnType<typeof vi.fn>
  confirmResume: ReturnType<typeof vi.fn>
  installCredential: ReturnType<typeof vi.fn>
  pendingRequestCount: number
}
type FakeTransport = {
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  setGeneration: ReturnType<typeof vi.fn>
  setDataOrigin: ReturnType<typeof vi.fn>
  metadataFor: ReturnType<typeof vi.fn>
  openConnection: ReturnType<typeof vi.fn>
}

const fakes = vi.hoisted(() => ({
  controls: new Array<FakeControl>(),
  transports: new Array<FakeTransport>(),
  controlConnect: vi.fn(),
  exchange: vi.fn(),
  assign: vi.fn()
}))

vi.mock('./director/relay-http-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RelayHttpClientModule>()),
  exchangeRelayAuthorization: fakes.exchange,
  requestRelayAssignment: fakes.assign
}))

vi.mock('./control-channel/relay-control-client', () => ({
  RelayControlClient: class {
    connect = fakes.controlConnect
    closeNow = vi.fn()
    isLive = vi.fn(() => true)
    refreshAuthorization = vi.fn()
    confirmResume = vi.fn().mockResolvedValue({
      type: 'device-resume-confirmed',
      v: 1,
      reqId: 'confirm-1',
      currentVersion: 1,
      acceptedAs: 'current',
      renewed: true,
      resumeExpiresAt: 100_000
    })
    installCredential = vi.fn().mockResolvedValue({
      type: 'device-credential-installed',
      v: 1,
      reqId: 'install-1',
      authorizationMode: 'relay-basis',
      currentVersion: 1,
      resumeExpiresAt: 100_000
    })
    pendingRequestCount = 0

    constructor(readonly options: (typeof fakes.controls)[number]['options']) {
      fakes.controls.push(this)
    }
  }
}))

vi.mock('../rpc/transports/relay-transport', () => ({
  CloudRelayTransport: class {
    start = vi.fn().mockResolvedValue(undefined)
    stop = vi.fn().mockResolvedValue(undefined)
    setGeneration = vi.fn()
    setDataOrigin = vi.fn()
    metadataFor = vi.fn()
    hasConnection = vi.fn(() => false)
    openConnection = vi.fn().mockResolvedValue(undefined)

    constructor() {
      fakes.transports.push(this)
    }
  }
}))

import { RelaySessionBroker } from './session-lifecycle/relay-session-broker'
import { StaleRelayBrokerError } from './session-lifecycle/relay-session-broker-contract'
import { RelayHttpError } from './director/relay-http-client'
import { RelayAuthCoordinator } from './authentication/relay-auth-coordinator'
import type { RelayAuthContext } from './authentication/relay-auth-identity'
import { RELAY_HOST_CLOSE_REASON } from '../../../shared/remote-runtime/relay/relay-host-close-reason'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('RelaySessionBroker lifecycle ownership', () => {
  beforeEach(() => {
    fakes.controls.length = 0
    fakes.transports.length = 0
    fakes.controlConnect.mockReset()
    fakes.exchange.mockReset().mockResolvedValue({ relayToken: 'relay-jwt', expiresAt: 1_000_000 })
    fakes.assign.mockReset().mockResolvedValue(relayAssignment('https://relay.example.test', 1))
  })

  it('publishes the assigned cell with the status and drops it on close', async () => {
    fakes.controlConnect.mockResolvedValue({
      type: 'host-hello-ack',
      v: 1,
      generation: 1,
      controlResumeSecret: 'A'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: [],
      pendingConns: []
    } satisfies RelayHostHelloAckMessage)
    const onStatus = vi.fn()

    const broker = await RelaySessionBroker.connect(brokerOptions({ onStatus }))

    expect(onStatus.mock.calls).toContainEqual(['connecting', undefined])
    expect(onStatus).toHaveBeenLastCalledWith('registered', 'https://relay.example.test')

    // The pool still holds the rotating assignment while publishing offline; do not expose its dead cell.
    fakes.controls[0]!.options.onClose(1006)
    expect(onStatus.mock.calls).toContainEqual(['offline', undefined])
    expect(onStatus.mock.calls).toContainEqual(['draining', 'https://relay.example.test'])

    broker.closeNow()
    expect(onStatus).toHaveBeenLastCalledWith('offline')
  })

  it('closes partially opened resources without publishing stale state', async () => {
    const controlAck = deferred<RelayHostHelloAckMessage>()
    fakes.controlConnect.mockReturnValue(controlAck.promise)
    let current = true
    const statuses: string[] = []
    const keypair = nacl.box.keyPair()
    const detachTransport = vi.fn()
    const connecting = RelaySessionBroker.connect({
      authConfig: {
        relayTokenEndpoint: 'https://auth.example.test/v1/relay-token',
        relayDirectorUrl: 'https://relay.example.test'
      } as OrcaCloudAuthConfig,
      accessToken: 'access-token',
      identity: { userId: 'user-1', profileId: 'profile-1', organizationId: 'org-1' },
      keypair: {
        ...keypair,
        publicKeyB64: Buffer.from(keypair.publicKey).toString('base64')
      },
      appVersion: '1.0.0',
      mobileSocketWiring: { attachTransport: vi.fn(() => detachTransport) } as never,
      isCurrent: () => current,
      refreshAccessToken: async () => ({ accessToken: null }),
      onStatus: (status) => statuses.push(status)
    })
    await vi.waitFor(() => expect(fakes.controls).toHaveLength(1))
    const transportStopped = deferred<void>()
    fakes.transports[0]!.stop.mockReturnValue(transportStopped.promise)
    current = false
    controlAck.resolve({
      type: 'host-hello-ack',
      v: 1,
      generation: 1,
      controlResumeSecret: 'A'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: [],
      pendingConns: []
    })

    await expect(connecting).rejects.toBeInstanceOf(StaleRelayBrokerError)
    expect(fakes.controls[0]!.closeNow).toHaveBeenCalledOnce()
    expect(fakes.transports[0]!.stop).toHaveBeenCalledOnce()
    expect(detachTransport).not.toHaveBeenCalled()
    transportStopped.resolve(undefined)
    await vi.waitFor(() => expect(detachTransport).toHaveBeenCalledOnce())
    expect(statuses).toEqual(['connecting'])
  })

  it('fails connect when the control closes before origin activation', async () => {
    // hello-ack and close can share a parser turn; never publish already-closed control.
    fakes.controlConnect.mockImplementationOnce(async () => {
      fakes.controls[0]!.options.onClose(1006)
      return {
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: 'A'.repeat(43),
        leaseExpiresAt: 1_000_000,
        activeConnIds: [],
        pendingConns: []
      } satisfies RelayHostHelloAckMessage
    })
    const statuses: string[] = []

    await expect(
      RelaySessionBroker.connect(brokerOptions({ onStatus: (status) => statuses.push(status) }))
    ).rejects.toThrow('relay_control_closed_before_activation')

    expect(statuses).not.toContain('registered')
    expect(statuses.at(-1)).toBe('offline')
    await vi.waitFor(() => expect(fakes.transports[0]!.stop).toHaveBeenCalled())
  })

  it('activates a new origin while keeping basis-bound work on the drained origin', async () => {
    const firstAck: RelayHostHelloAckMessage = {
      type: 'host-hello-ack',
      v: 1,
      generation: 1,
      controlResumeSecret: 'A'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: [],
      pendingConns: []
    }
    fakes.controlConnect.mockResolvedValueOnce(firstAck).mockResolvedValueOnce({
      ...firstAck,
      generation: 2,
      controlResumeSecret: 'B'.repeat(43)
    })
    fakes.assign
      .mockResolvedValueOnce(relayAssignment('https://relay-c1.example.test', 1))
      .mockResolvedValueOnce(relayAssignment('https://relay-c2.example.test', 2))
    const resolvePreferredRegion = vi
      .fn()
      .mockResolvedValueOnce('asia-east2')
      .mockResolvedValueOnce('us-central1')
    const broker = await RelaySessionBroker.connect(
      brokerOptions({
        onStatus: vi.fn(),
        resolvePreferredRegion
      })
    )
    expect(fakes.assign).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        preferredRegion: 'asia-east2',
        reconnect: true,
        // Rate-gate waits depend on superseded-caller fencing.
        isCurrent: expect.any(Function)
      })
    )
    const wiredIsCurrent = (fakes.assign.mock.calls[0]![0] as { isCurrent: () => boolean })
      .isCurrent
    expect(wiredIsCurrent()).toBe(true)
    fakes.controls[0]!.options.onConnectionOpen({
      connId: 'old-basis',
      connTicket: 'T'.repeat(43),
      kind: 'resume',
      relayDeviceId: 'device-1',
      attachDeadlineMs: 1_000
    })
    fakes.controls[0]!.options.onDrain({
      type: 'drain',
      graceMs: 30_000,
      recovery: 'resolve-director'
    })
    await vi.waitFor(() => expect(fakes.controls).toHaveLength(2))

    expect(fakes.assign).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ preferredRegion: 'us-central1', reconnect: true })
    )
    expect(resolvePreferredRegion).toHaveBeenCalledTimes(2)

    expect(broker.endpoint?.cellUrl).toBe('https://relay-c2.example.test')
    expect(fakes.transports[0]!.openConnection).toHaveBeenCalledOnce()
    expect(fakes.controls[0]!.closeNow).not.toHaveBeenCalled()
    expect(fakes.transports[0]!.stop).not.toHaveBeenCalled()
    await broker.confirmResume('old-basis', 'confirm-1')
    expect(fakes.controls[0]!.confirmResume).toHaveBeenCalledWith('old-basis', 'confirm-1')
    await broker.installCredential(
      'device-1',
      { reqId: 'install-1', newResumeTokenHash: 'H'.repeat(43) },
      { mode: 'relay-basis', basisConnId: 'old-basis' }
    )
    expect(fakes.controls[0]!.installCredential).toHaveBeenCalledOnce()
  })

  it('rebinds the same process generation with its control resume secret', async () => {
    const ack: RelayHostHelloAckMessage = {
      type: 'host-hello-ack',
      v: 1,
      generation: 7,
      controlResumeSecret: 'R'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: ['existing-basis'],
      pendingConns: []
    }
    fakes.controlConnect.mockResolvedValueOnce(ack).mockResolvedValueOnce({
      ...ack,
      leaseExpiresAt: 2_000_000
    })
    fakes.assign
      .mockResolvedValueOnce(relayAssignment('https://relay.example.test', 1))
      .mockResolvedValueOnce(relayAssignment('https://relay.example.test', 1))
    const broker = await RelaySessionBroker.connect(brokerOptions())
    fakes.controls[0]!.options.onDrain({
      type: 'drain',
      graceMs: 5_000,
      recovery: 'resolve-director'
    })
    await vi.waitFor(() => expect(fakes.controls).toHaveLength(2))

    expect(fakes.transports).toHaveLength(1)
    expect(fakes.controls[1]!.options.previousGeneration).toBe(7)
    expect(fakes.controls[1]!.options.controlResumeSecret).toBe('R'.repeat(43))
    await broker.confirmResume('existing-basis', 'confirm-1')
    expect(fakes.controls[1]!.confirmResume).toHaveBeenCalledOnce()
  })

  it('hardens control rotation against short/malformed leases: safe fraction cap and minimum retry delay', async () => {
    vi.useFakeTimers()
    try {
      const shortAck: RelayHostHelloAckMessage = {
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: 'R'.repeat(43),
        leaseExpiresAt: 10_000,
        activeConnIds: [],
        pendingConns: []
      }
      fakes.controlConnect.mockResolvedValue(shortAck)
      fakes.assign.mockResolvedValue({
        cellUrl: 'https://relay.example.test',
        assignmentEpoch: 1,
        leaseExpiresAt: 10_000
      })

      const broker = await RelaySessionBroker.connect(
        brokerOptions({
          now: () => 0,
          random: () => 0
        })
      )

      expect(fakes.controlConnect).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1)
      expect(fakes.controlConnect).toHaveBeenCalledTimes(1)

      broker.closeNow()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports the assigned cell each time an origin registers', async () => {
    fakes.controlConnect.mockResolvedValue({
      type: 'host-hello-ack',
      v: 1,
      generation: 1,
      controlResumeSecret: 'A'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: [],
      pendingConns: []
    } satisfies RelayHostHelloAckMessage)
    fakes.assign
      .mockResolvedValueOnce(relayAssignment('https://cell-a.relay.example.test', 1))
      .mockResolvedValueOnce(relayAssignment('https://cell-b.relay.example.test', 2))
    const onAssignedCellActive = vi.fn()

    await RelaySessionBroker.connect(brokerOptions({ onAssignedCellActive }))
    expect(onAssignedCellActive.mock.calls).toEqual([['https://cell-a.relay.example.test']])
    fakes.controls[0]!.options.onDrain({
      type: 'drain',
      graceMs: 5_000,
      recovery: 'resolve-director'
    })
    await vi.waitFor(() => expect(onAssignedCellActive).toHaveBeenCalledTimes(2))
    expect(onAssignedCellActive).toHaveBeenLastCalledWith('https://cell-b.relay.example.test')
  })

  it('attaches a phone whose accept straddles a control rebind', async () => {
    const ack: RelayHostHelloAckMessage = {
      type: 'host-hello-ack',
      v: 1,
      generation: 7,
      controlResumeSecret: 'R'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: [],
      pendingConns: []
    }
    fakes.controlConnect.mockResolvedValueOnce(ack).mockResolvedValueOnce({
      ...ack,
      leaseExpiresAt: 2_000_000,
      // Drain must replay once-announced connections or their phones hit the 10s attach deadline (4404).
      pendingConns: [{ connId: 'straddling-basis', connTicket: 'T'.repeat(43) }]
    })
    fakes.assign.mockResolvedValue(relayAssignment('https://relay.example.test', 1))
    const broker = await RelaySessionBroker.connect(brokerOptions())
    fakes.controls[0]!.options.onConnectionOpen({
      connId: 'straddling-basis',
      connTicket: 'T'.repeat(43),
      kind: 'invite',
      relayDeviceId: 'device-1',
      attachDeadlineMs: 10_000
    })
    fakes.transports[0]!.openConnection.mockClear()

    fakes.controls[0]!.options.onDrain({
      type: 'drain',
      graceMs: 5_000,
      recovery: 'resolve-director'
    })
    await vi.waitFor(() => expect(fakes.controls).toHaveLength(2))

    expect(fakes.transports).toHaveLength(1)
    await vi.waitFor(() =>
      expect(fakes.transports[0]!.openConnection).toHaveBeenCalledWith({
        type: 'conn-open',
        connId: 'straddling-basis',
        connTicket: 'T'.repeat(43),
        kind: 'invite',
        relayDeviceId: 'device-1',
        attachDeadlineMs: 10_000
      })
    )
    await broker.confirmResume('straddling-basis', 'confirm-replay')
    expect(fakes.controls[1]!.confirmResume).toHaveBeenCalledWith(
      'straddling-basis',
      'confirm-replay'
    )
  })

  it('opens a fresh same-cell generation when process-local rebind state is lost', async () => {
    const ack: RelayHostHelloAckMessage = {
      type: 'host-hello-ack',
      v: 1,
      generation: 7,
      controlResumeSecret: 'R'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: [],
      pendingConns: []
    }
    fakes.controlConnect
      .mockResolvedValueOnce(ack)
      .mockRejectedValueOnce(new Error('relay_control_closed_4401'))
      .mockResolvedValueOnce({
        ...ack,
        generation: 1,
        controlResumeSecret: 'N'.repeat(43),
        leaseExpiresAt: 2_000_000
      })
    fakes.assign
      .mockResolvedValueOnce(relayAssignment('https://relay.example.test', 1))
      .mockResolvedValueOnce(relayAssignment('https://relay.example.test', 1))
    const onStatus = vi.fn()
    const broker = await RelaySessionBroker.connect(brokerOptions({ onStatus }))

    fakes.controls[0]!.options.onClose(1006)
    await vi.waitFor(() => expect(fakes.controls).toHaveLength(3))

    expect(fakes.controls[1]!.options.previousGeneration).toBe(7)
    expect(fakes.controls[1]!.options.controlResumeSecret).toBe('R'.repeat(43))
    expect(fakes.controls[2]!.options.previousGeneration).toBeUndefined()
    expect(fakes.controls[2]!.options.controlResumeSecret).toBeUndefined()
    expect(fakes.transports).toHaveLength(2)
    await vi.waitFor(() =>
      expect(onStatus).toHaveBeenLastCalledWith('registered', 'https://relay.example.test')
    )
    expect(broker.endpoint?.cellUrl).toBe('https://relay.example.test')
  })

  it('backs off drain resolution failures without duplicate retries or post-close work', async () => {
    vi.useFakeTimers()
    try {
      const ack: RelayHostHelloAckMessage = {
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: 'R'.repeat(43),
        leaseExpiresAt: 1_000_000,
        activeConnIds: [],
        pendingConns: []
      }
      fakes.controlConnect.mockResolvedValue(ack)
      fakes.assign
        .mockResolvedValueOnce(relayAssignment('https://relay.example.test', 1))
        .mockRejectedValue(new Error('director_unavailable'))
      const broker = await RelaySessionBroker.connect(brokerOptions({ random: () => 0.5 }))
      const drain = {
        type: 'drain' as const,
        graceMs: 5_000,
        recovery: 'resolve-director' as const
      }

      fakes.controls[0]!.options.onDrain(drain)
      await vi.advanceTimersByTimeAsync(0)
      // Drain first wait is U(0, DRAIN_SPREAD_MS=10000); random=0.5 → 5000ms.
      expect(fakes.assign).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(4999)
      expect(fakes.assign).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(fakes.assign).toHaveBeenCalledTimes(2)
      // Failed assign backs off at ladder 2s * random=0.5 → 1000ms (no second drain).
      await vi.advanceTimersByTimeAsync(999)
      expect(fakes.assign).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(fakes.assign).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(1999)
      expect(fakes.assign).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(1)
      expect(fakes.assign).toHaveBeenCalledTimes(4)

      broker.closeNow()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fakes.assign).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a pending drain retry and escalates a 4401 close to the owner', async () => {
    vi.useFakeTimers()
    try {
      const ack: RelayHostHelloAckMessage = {
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: 'R'.repeat(43),
        leaseExpiresAt: 1_000_000,
        activeConnIds: [],
        pendingConns: []
      }
      fakes.controlConnect.mockResolvedValue(ack)
      fakes.assign
        .mockResolvedValueOnce({
          cellUrl: 'https://relay.example.test',
          assignmentEpoch: 1,
          leaseExpiresAt: 1_000_000
        })
        .mockRejectedValue(new RelayHttpError('assignment', 503))
      const onBadOuterCredential = vi.fn()
      const broker = await RelaySessionBroker.connect(
        brokerOptions({ onBadOuterCredential, random: () => 0.5 })
      )

      // A director outage arms the drain retry with the current relay token.
      fakes.controls[0]!.options.onDrain({
        type: 'drain',
        graceMs: 0,
        recovery: 'resolve-director'
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(fakes.assign).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(5000)
      expect(fakes.assign).toHaveBeenCalledTimes(2)

      // The 4401 arrives while that retry is still pending: the dead token
      // must not be drain-retried, and the owner is told to remint instead.
      fakes.controls[0]!.options.onClose(4401)
      expect(onBadOuterCredential).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fakes.assign).toHaveBeenCalledTimes(2)
      expect(broker.isLive()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('origin-pool: a 4401 during an in-flight drain resolution cancels the retry first and fails the revoked request fast', async () => {
    vi.useFakeTimers()
    try {
      const ack: RelayHostHelloAckMessage = {
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: 'R'.repeat(43),
        leaseExpiresAt: 1_000_000,
        activeConnIds: [],
        pendingConns: []
      }
      fakes.controlConnect.mockResolvedValue(ack)
      let releaseInFlight: (value: unknown) => void = () => {}
      fakes.assign
        .mockResolvedValueOnce({
          cellUrl: 'https://relay.example.test',
          assignmentEpoch: 1,
          leaseExpiresAt: 1_000_000
        })
        .mockRejectedValueOnce(new RelayHttpError('assignment', 503))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseInFlight = resolve
            })
        )
      const order: string[] = []
      const onBadOuterCredential = vi.fn(() => order.push('remint'))
      const broker = await RelaySessionBroker.connect(
        brokerOptions({ onBadOuterCredential, random: () => 0.5 })
      )
      const controlsBefore = fakes.controls.length

      // First drain resolution fails (503) and arms the drain retry; the retry
      // then starts a second resolution that is still in flight with the token.
      fakes.controls[0]!.options.onDrain({
        type: 'drain',
        graceMs: 0,
        recovery: 'resolve-director'
      })
      await vi.advanceTimersByTimeAsync(5000)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fakes.assign).toHaveBeenCalledTimes(3)

      // 4401: the owner is told to remint only after the drain retry is cancelled
      // synchronously in the same turn (nothing is left scheduled to race it).
      fakes.controls[0]!.options.onClose(4401)
      order.push('after-close')
      expect(order).toEqual(['remint', 'after-close'])
      expect(onBadOuterCredential).toHaveBeenCalledOnce()

      // The in-flight request that carried the revoked token now resolves: it must
      // not open a new cell or rebind with that token, and nothing retries it.
      releaseInFlight({
        cellUrl: 'https://relay-2.example.test',
        assignmentEpoch: 2,
        leaseExpiresAt: 1_000_000
      })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fakes.controls.length).toBe(controlsBefore)
      expect(fakes.assign).toHaveBeenCalledTimes(3)
      expect(broker.isLive()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry drain resolution before the director Retry-After window', async () => {
    vi.useFakeTimers()
    try {
      const ack: RelayHostHelloAckMessage = {
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: 'R'.repeat(43),
        leaseExpiresAt: 1_000_000,
        activeConnIds: [],
        pendingConns: []
      }
      fakes.controlConnect.mockResolvedValue(ack)
      fakes.assign
        .mockResolvedValueOnce(relayAssignment('https://relay.example.test', 1))
        .mockRejectedValue(new RelayHttpError('assignment', 503, 30_000))
      const broker = await RelaySessionBroker.connect(brokerOptions({ random: () => 0.5 }))

      fakes.controls[0]!.options.onDrain({
        type: 'drain',
        graceMs: 5_000,
        recovery: 'resolve-director'
      })
      await vi.advanceTimersByTimeAsync(5000)
      expect(fakes.assign).toHaveBeenCalledTimes(2)
      // First drain retry failed with Retry-After 30s plus drain-spread jitter (5000 at random=0.5).
      await vi.advanceTimersByTimeAsync(34_999)
      expect(fakes.assign).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(fakes.assign).toHaveBeenCalledTimes(3)
      broker.closeNow()
    } finally {
      vi.useRealTimers()
    }
  })

  it('recovers through a new origin after the director failure clears', async () => {
    vi.useFakeTimers()
    try {
      const ack: RelayHostHelloAckMessage = {
        type: 'host-hello-ack',
        v: 1,
        generation: 1,
        controlResumeSecret: 'R'.repeat(43),
        leaseExpiresAt: 1_000_000,
        activeConnIds: [],
        pendingConns: []
      }
      fakes.controlConnect.mockResolvedValue(ack)
      fakes.assign
        .mockResolvedValueOnce(relayAssignment('https://relay-c1.example.test', 1))
        .mockRejectedValueOnce(new Error('director_unavailable'))
        .mockResolvedValueOnce(relayAssignment('https://relay-c2.example.test', 2))
      const broker = await RelaySessionBroker.connect(brokerOptions({ random: () => 0.5 }))

      fakes.controls[0]!.options.onDrain({
        type: 'drain',
        graceMs: 5_000,
        recovery: 'resolve-director'
      })
      await vi.advanceTimersByTimeAsync(4999)
      expect(broker.endpoint?.cellUrl).toBe('https://relay-c1.example.test')
      await vi.advanceTimersByTimeAsync(1)
      // 5000ms is the failed director retry; ladder backoff 1000ms then c2.
      expect(broker.endpoint?.cellUrl).toBe('https://relay-c1.example.test')
      expect(fakes.assign).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(999)
      expect(broker.endpoint?.cellUrl).toBe('https://relay-c1.example.test')
      await vi.advanceTimersByTimeAsync(1)
      expect(broker.endpoint?.cellUrl).toBe('https://relay-c2.example.test')
      expect(fakes.assign).toHaveBeenCalledTimes(3)
      broker.closeNow()
    } finally {
      vi.useRealTimers()
    }
  })
})

// Renewal can discover auth loss before the coordinator; its close must carry the reason.
describe('RelaySessionBroker renewal close reason', () => {
  const signedInContext: RelayAuthContext = {
    identity: { userId: 'user-1', profileId: 'profile-1', organizationId: 'org-1' },
    accessToken: 'access-token',
    relayEntitled: true
  }

  beforeEach(() => {
    fakes.controls.length = 0
    fakes.transports.length = 0
    fakes.controlConnect.mockReset().mockResolvedValue({
      type: 'host-hello-ack',
      v: 1,
      generation: 1,
      controlResumeSecret: 'A'.repeat(43),
      leaseExpiresAt: 1_000_000,
      activeConnIds: [],
      pendingConns: []
    } satisfies RelayHostHelloAckMessage)
    // An expired lease schedules renewal on the next turn.
    fakes.exchange.mockReset().mockResolvedValue({ relayToken: 'relay-jwt', expiresAt: 0 })
    fakes.assign.mockReset().mockResolvedValue(relayAssignment('https://relay.example.test', 1))
  })

  async function closeReasonAfterRenewalReads(
    secondRead: RelayAuthContext | null
  ): Promise<unknown[]> {
    let reads = 0
    const coordinator = new RelayAuthCoordinator({
      readContext: async () => (++reads === 1 ? signedInContext : secondRead),
      openBroker: ({ context, isCurrent, refreshAccessToken }) =>
        RelaySessionBroker.connect(
          brokerOptions({ accessToken: context.accessToken, isCurrent, refreshAccessToken })
        ),
      onStatus: vi.fn()
    })
    coordinator.reconcile()
    await vi.waitFor(() => expect(fakes.controls[0]?.closeNow).toHaveBeenCalled())
    coordinator.stop()
    return fakes.controls[0]!.closeNow.mock.calls[0]!
  }

  it('names the sign-out when its renewal reads the lost session first', async () => {
    await expect(closeReasonAfterRenewalReads(null)).resolves.toEqual([
      RELAY_HOST_CLOSE_REASON.SIGNED_OUT
    ])
  })

  it('stays silent when its renewal finds the entitlement gone but the session alive', async () => {
    await expect(
      closeReasonAfterRenewalReads({ ...signedInContext, relayEntitled: false })
    ).resolves.toEqual([undefined])
  })
})

function relayAssignment(
  cellUrl: string,
  assignmentEpoch: number
): RelayHttpClientModule.RelayAssignment {
  return { v: 1, cellUrl, assignmentEpoch, lease: 'assignment-lease' }
}

function brokerOptions(
  overrides: Partial<Parameters<typeof RelaySessionBroker.connect>[0]> = {}
): Parameters<typeof RelaySessionBroker.connect>[0] {
  const keypair = nacl.box.keyPair()
  return {
    authConfig: {
      relayTokenEndpoint: 'https://auth.example.test/v1/relay-token',
      relayDirectorUrl: 'https://relay.example.test'
    } as OrcaCloudAuthConfig,
    accessToken: 'access-token',
    identity: { userId: 'user-1', profileId: 'profile-1', organizationId: 'org-1' },
    keypair: {
      ...keypair,
      publicKeyB64: Buffer.from(keypair.publicKey).toString('base64')
    },
    appVersion: '1.0.0',
    mobileSocketWiring: { attachTransport: vi.fn(() => () => {}) } as never,
    isCurrent: () => true,
    refreshAccessToken: async () => ({ accessToken: null }),
    onStatus: vi.fn(),
    now: () => 0,
    random: () => 0,
    ...overrides
  }
}
