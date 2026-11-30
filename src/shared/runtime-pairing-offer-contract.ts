import { lazyZodSchema } from './schema/lazy-zod-schema'
import { z } from 'zod'
import { PairingCreateOfferParamsSchema } from './remote-runtime/pairing/pairing-create-offer-contract'

export const RUNTIME_PAIRING_CREATE_OFFER_METHOD = 'pairing.createOffer'
export const RUNTIME_PAIRING_OFFER_UNAVAILABLE_CODE = 'runtime_pairing_offer_unavailable'

export const PairingCreateRuntimeOfferParamsSchema = lazyZodSchema(() =>
  z
    .object({
      address: z
        .string()
        .trim()
        .min(1, 'address must be a non-empty hostname, IP, or WebSocket URL')
        .optional(),
      rotate: z.boolean().optional()
    })
    .strict()
)

export type PairingCreateRuntimeOfferParams = z.infer<typeof PairingCreateRuntimeOfferParamsSchema>

// Older fork CLIs sent a runtime offer without a scope field.
export const PairingCreateCompatibleOfferParamsSchema = lazyZodSchema(() =>
  z.union([PairingCreateOfferParamsSchema, PairingCreateRuntimeOfferParamsSchema])
)

export type PairingCreateRuntimeOfferAvailable = {
  available: true
  pairingUrl: string
  endpoint: string
  deviceId: string
  webClientUrl: string | null
}

export type PairingCreateRuntimeOfferUnavailable = {
  available: false
  reason: string
  guidance: string
}

export type PairingCreateRuntimeOfferResult =
  | PairingCreateRuntimeOfferAvailable
  | PairingCreateRuntimeOfferUnavailable
