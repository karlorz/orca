import {
  MOBILE_PAIRING_CREATE_OFFER_METHOD,
  type PairingCreateMobileOfferAvailable,
  type PairingCreateMobileOfferResult
} from '../../shared/mobile-pairing-offer-contract'
import {
  RUNTIME_PAIRING_CREATE_OFFER_METHOD,
  type PairingCreateRuntimeOfferAvailable,
  type PairingCreateRuntimeOfferResult
} from '../../shared/runtime-pairing-offer-contract'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'

export const pairingOfferCommand: CommandHandler = async ({ client, flags, json }) => {
  rejectRemoteSelectionFlags(
    flags,
    '`orca pairing offer`. It mints an offer on this machine, so a routed answer would pair a different host.',
    {
      nextSteps: [
        'Drop --environment and --pairing-code, then run `orca pairing offer --scope mobile|runtime --json` on the machine you want to pair with.'
      ]
    }
  )
  const scope = flags.get('scope')
  if (scope !== 'mobile' && scope !== 'runtime') {
    throw new RuntimeClientError(
      'invalid_argument',
      scope === undefined
        ? 'pairing offer requires --scope mobile or --scope runtime'
        : `Unknown --scope ${String(scope)}. pairing offer requires --scope mobile or --scope runtime.`
    )
  }
  const pairingAddress = flags.get('pairing-address')
  if (
    pairingAddress !== undefined &&
    (typeof pairingAddress !== 'string' || pairingAddress.trim() === '')
  ) {
    throw new RuntimeClientError('invalid_argument', 'Flag --pairing-address requires a value.')
  }
  const rotate = flags.get('rotate') === true
  const params = {
    ...(typeof pairingAddress === 'string' ? { address: pairingAddress.trim() } : {}),
    ...(rotate ? { rotate: true } : {})
  }
  if (scope === 'runtime') {
    let response: RuntimeRpcSuccess<PairingCreateRuntimeOfferResult>
    try {
      response = await client.call<PairingCreateRuntimeOfferResult>(
        RUNTIME_PAIRING_CREATE_OFFER_METHOD,
        params
      )
    } catch (error) {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca server does not support CLI runtime pairing offers. Update serve/orcad on this host and try again.',
          {
            nextSteps: [
              'Update Orca on this host, then run `orca pairing offer --scope runtime --json` again.'
            ]
          }
        )
      }
      throw error
    }
    const offer = response.result
    if (!offer.available) {
      throw new RuntimeClientError(offer.reason, offer.guidance)
    }
    printResult({ ...response, result: offer }, json, formatRuntimePairingOffer)
    return
  }
  let response: RuntimeRpcSuccess<PairingCreateMobileOfferResult>
  try {
    response = await client.call<PairingCreateMobileOfferResult>(
      MOBILE_PAIRING_CREATE_OFFER_METHOD,
      params
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca desktop does not support CLI mobile pairing offers. Update the local desktop and try again.',
        {
          nextSteps: [
            'Update Orca on this computer, then run `orca pairing offer --scope mobile --json` again.'
          ]
        }
      )
    }
    throw error
  }
  const offer = response.result
  if (!offer.available) {
    throw new RuntimeClientError(
      offer.reason,
      offer.guidance,
      offer.relayFailure ? { relayFailure: offer.relayFailure } : undefined
    )
  }
  printResult({ ...response, result: offer }, json, formatMobilePairingOffer)
}

function formatMobilePairingOffer(result: PairingCreateMobileOfferAvailable): string {
  const endpoint = result.endpoint ?? 'relay'
  return [
    'Mobile pairing offer — treat this URL as a credential. Do not put it in logs or reports.',
    result.pairingUrl,
    `device ${result.deviceId}  ${result.connectionMode}  ${endpoint}`
  ].join('\n')
}

function formatRuntimePairingOffer(result: PairingCreateRuntimeOfferAvailable): string {
  return [
    'Runtime pairing offer — treat this URL as a credential. Do not put it in logs or reports.',
    result.pairingUrl,
    `device ${result.deviceId}  ${result.endpoint}`
  ].join('\n')
}
