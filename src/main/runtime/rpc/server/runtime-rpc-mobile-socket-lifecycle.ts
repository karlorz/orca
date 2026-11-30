import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { placeUnshownLiveTerminalsBestEffort } from '../../terminal/adoption/unshown-live-terminal-placement'
import { WebSocketTransport } from '../transports/websocket/ws-transport'
import { wsFallbackPortLadder } from '../transports/websocket/ws-fallback-port-store'
import type { DeviceRegistry } from './pairing/device-registry'
import type { E2EEKeypair } from './pairing/e2ee-keypair'
import { UnpairedDeviceAuthThrottle } from '../mobile/unpaired-device-auth-throttle'
import { MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import { RuntimeRpcWebSocketDispatch } from './runtime-rpc-websocket-dispatch'
import { formatWsEndpoint } from './runtime-rpc-pairing-types'

export class RuntimeRpcMobileSocketLifecycle extends RuntimeRpcWebSocketDispatch {
  // Share WS construction/wiring between startup and pairing-time rebind.
  protected async startWebSocketTransport(options: {
    host: string
    port: number
    preferPinnedPort: boolean
    requirePinnedPort?: boolean
    fallbackPort?: number
  }): Promise<{ transport: WebSocketTransport; endpoint: string }> {
    const deviceRegistry = this.deviceRegistry
    const e2eeKeypair = this.e2eeKeypair
    if (!deviceRegistry || !e2eeKeypair) {
      throw new Error('WebSocket transport requires an initialized pairing identity')
    }
    const wsTransport = new WebSocketTransport({
      host: options.host,
      port: options.port,
      staticRoot: this.webClientRoot,
      ...(this.webSocketSourceGuard ? { sourceGuard: this.webSocketSourceGuard } : {}),
      ...(options.fallbackPort !== undefined ? { fallbackPort: options.fallbackPort } : {}),
      ...(options.preferPinnedPort ? { preferPinnedPort: true } : {}),
      ...(options.requirePinnedPort ? { requirePinnedPort: true } : {}),
      fallbackLadder: wsFallbackPortLadder(this.wsPort)
    })
    const mobileSocketWiring = this.ensureMobileSocketWiring(deviceRegistry, e2eeKeypair)
    this.detachWebSocketWiring = mobileSocketWiring.attachTransport(wsTransport, (ws) => {
      const sourceClass = wsTransport.sourceClassOf(ws)
      return sourceClass ? { transport: 'direct', sourceClass } : { transport: 'direct' }
    })

    try {
      await wsTransport.start()
    } catch (error) {
      // Detach listeners that failed to bind so session wiring never retains dead revocation targets.
      this.detachWebSocketWiring?.()
      this.detachWebSocketWiring = null
      throw error
    }
    this.wsBoundHost = options.host
    return {
      transport: wsTransport,
      endpoint: formatWsEndpoint(options.host, wsTransport.resolvedPort)
    }
  }

  // Direct/relay sockets share session wiring captured by brokers; swap transports within it during rebind or relay identity/binary/revocation state is lost.
  protected ensureMobileSocketWiring(
    deviceRegistry: DeviceRegistry,
    e2eeKeypair: E2EEKeypair
  ): MobileSocketWiring {
    if (this.mobileSocketWiring) {
      return this.mobileSocketWiring
    }
    // Allow one re-pair notification per session, including across rebinds.
    this.unpairedDeviceAuthThrottle = new UnpairedDeviceAuthThrottle({
      onTrigger: () => this.onUnpairedDeviceAuthFailure?.()
    })
    const connectionLog = this.startClientConnectionLog()
    const mobileSocketWiring = new MobileSocketWiring({
      deviceRegistry,
      e2eeKeypair,
      onText: (socket, plaintext, reply, sendBinary) => {
        void this.trackSocketRequest(socket, plaintext, reply, () =>
          this.handleWebSocketMessage(
            plaintext,
            reply,
            sendBinary,
            undefined,
            socket.ws,
            socket.device.deviceToken ?? null,
            socket
          )
        )
      },
      onBinary: (socket, bytes) => {
        this.handleWebSocketBinaryMessage(bytes, socket.ws)
      },
      onReady: (socket) => {
        connectionLog.record('connected', socket)
        if (socket.transport.transport === 'direct') {
          this.authenticatedSourceRecorder.note(socket.transport.sourceClass)
        }
        this.mobileRelayPairingProvider?.onDemandStateChanged?.()
        if (socket.clientCapabilities.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY)) {
          this.runtime.noteAgentLaunchClientReady?.()
        }
        // Publish every live host terminal as a tab on attach.
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          void placeUnshownLiveTerminalsBestEffort(this.runtime)
        }
        // Update capabilities once per socket; only phones send their own later update.
        if (socket.device.scope === 'runtime') {
          this.runtime.sidebarFacts?.noteRuntimeClient(
            socket.connectionId,
            socket.clientCapabilities
          )
        }
      },
      onClose: (socket, hasOtherConnections) => {
        if (!socket) {
          return
        }
        this.abortWebSocketDispatches(socket.ws)
        this.mobileDesktopRelay?.closePhoneConnection(socket.connectionId)
        // Stream cleanup is socket-scoped; disconnect state spans all transports for that device.
        this.runtime.cleanupSubscriptionsForConnection(socket.connectionId)
        this.runtime.getPetSpeechDeviceRegistry?.()?.cleanupConnection(socket.connectionId)
        // Optional: runtime stand-ins without staged saves must still close cleanly.
        void this.runtime.stagedFileSaves?.abortConnection(socket.connectionId)
        this.binaryMessageRouter.deleteConnection(socket.connectionId)
        this.declaredDesktopClients.forget(socket.connectionId)
        connectionLog.record('disconnected', socket)
        if (!hasOtherConnections) {
          this.runtime.onClientDisconnected(socket.device.clientId)
        }
      },
      // Relay handles authorization upstream; only direct failures prompt local re-pairing.
      onUnpairedDeviceAuthFailure: (metadata) => {
        if (metadata.transport === 'direct') {
          this.unpairedDeviceAuthThrottle?.recordFailure()
        }
      }
    })
    this.mobileSocketWiring = mobileSocketWiring
    return mobileSocketWiring
  }
}
