import { defineMethod } from '../../core'
import {
  MOBILE_PAIRING_CREATE_OFFER_METHOD,
  MOBILE_PAIRING_OFFER_UNAVAILABLE_CODE,
  PairingCreateMobileOfferParamsSchema
} from '../../../../../shared/mobile-pairing-offer-contract'

export const FORK_PAIRING_OFFER_METHODS = [
  defineMethod({
    name: MOBILE_PAIRING_CREATE_OFFER_METHOD,
    permission: 'pairing-admin',
    share: 'not-shared',
    params: PairingCreateMobileOfferParamsSchema,
    handler: async (params, ctx) => {
      if (!ctx.mobilePairingOffers) {
        throw Object.assign(
          new Error(
            'Mobile pairing offers are available only on the local desktop runtime. Use the desktop app for a phone QR, or run `orca pairing offer --scope runtime` on this host.'
          ),
          { code: MOBILE_PAIRING_OFFER_UNAVAILABLE_CODE }
        )
      }
      return await ctx.mobilePairingOffers.create(params)
    }
  })
]
