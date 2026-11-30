import { prefixRpcMethodGroup, type LazyRpcMethodGroup } from '../lazy-rpc-method-group'

export const LAZY_PAIRING_RPC_METHOD_GROUPS: readonly LazyRpcMethodGroup[] = [
  prefixRpcMethodGroup(
    ['pairing.'],
    async () => (await import('./pairing/pairing')).PAIRING_METHODS,
    { exactNames: ['host.peerDesktops', 'host.declareClient', 'host.declareAccount'] }
  ),
  prefixRpcMethodGroup(['mobileRelay.', 'mobileWeb.'], async () => {
    const [
      { MOBILE_RELAY_HOSTS_METHODS },
      { MOBILE_PROJECT_SECTIONS_METHODS },
      { MOBILE_WEB_BUNDLE_METHODS }
    ] = await Promise.all([
      import('./pairing/mobile-relay-hosts'),
      import('./mobile-delivery/mobile-project-sections'),
      import('./mobile-delivery/mobile-web-bundle')
    ])
    return [
      ...MOBILE_RELAY_HOSTS_METHODS,
      ...MOBILE_PROJECT_SECTIONS_METHODS,
      ...MOBILE_WEB_BUNDLE_METHODS
    ]
  })
]
