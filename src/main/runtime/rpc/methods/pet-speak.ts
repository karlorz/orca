import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { z } from 'zod'
import { defineStreamingMethod, defineMethod } from '../core'
import type { ReplayablePetSpeakEvent } from '../../pet-speak-replay'
import { PET_SPEAK_CANCEL_REASONS } from '../../pet-speak-observability'

let petSpeakSubscriptionSeq = 0

const PetSpeechStatusSchema = lazyZodSchema(() =>
  z.object({
    installUuid: z.string().min(1, 'Missing installUuid'),
    modelName: z.string().min(1, 'Missing modelName'),
    enabled: z.boolean(),
    availability: z.enum(['available', 'disabled', 'unavailable']),
    activeEngine: z.string().optional(),
    supportedLanguages: z.array(z.string()).optional(),
    currentLanguage: z.string().optional(),
    selectedVoice: z.string().optional(),
    rate: z.number().optional(),
    lastOutcome: z.string().optional(),
    updatedAt: z.number().optional()
  })
)

const PetSpeakSubscribeParams = lazyZodSchema(() =>
  z.object({
    last_seen_seq: z
      .number()
      .int()
      .min(0, 'last_seen_seq must be a non-negative integer')
      .optional(),
    epoch: z.string().optional(),
    status: PetSpeechStatusSchema.optional()
  })
)

const PetSpeakStatusParams = PetSpeechStatusSchema

const PetSpeakUnsubscribeParams = lazyZodSchema(() =>
  z.object({
    subscriptionId: z
      .unknown()
      .transform((value) => (typeof value === 'string' && value.length > 0 ? value : ''))
      .pipe(z.string().min(1, 'Missing subscriptionId'))
  })
)

const PetSpeakEventId = lazyZodSchema(() =>
  z
    .string()
    .min(1, 'Missing event_id')
    .refine((id) => Array.from(id).length <= 128, 'event_id exceeds 128 Unicode characters')
)

const PetSpeakTimestamps = lazyZodSchema(() => z.record(z.string(), z.number().finite()).optional())

const PetSpeakAcceptedParams = lazyZodSchema(() =>
  z.object({
    event_id: PetSpeakEventId,
    timestamps: PetSpeakTimestamps
  })
)

const PetSpeakCompleteParams = lazyZodSchema(() =>
  z.object({
    event_id: PetSpeakEventId,
    outcome: z.enum(['spoken', 'voice-unavailable', 'playback-error', 'cancelled']),
    reason: z.enum(PET_SPEAK_CANCEL_REASONS).optional(),
    timestamps: PetSpeakTimestamps
  })
)

export const PET_SPEAK_METHODS = [
  defineStreamingMethod({
    name: 'pet.speak.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: PetSpeakSubscribeParams,
    handler: async (params, { runtime, connectionId }, emit) => {
      await new Promise<void>((resolve) => {
        let isDisposed = false
        const seq = ++petSpeakSubscriptionSeq
        const subscriptionId = `pet-speak-${connectionId ?? 'inproc'}-${seq}`
        const tracker = runtime.getPetVoiceSubscriptionTracker?.()
        const releaseTracker = tracker?.registerSubscription(subscriptionId)

        const teardown = (eventId?: string) => {
          if (isDisposed) {
            return
          }
          isDisposed = true
          releaseTracker?.()
          unsubscribe()
          if (eventId && runtime.handlePetSpeakComplete) {
            void runtime.handlePetSpeakComplete(eventId, 'voice-unavailable').catch(() => {})
          }
          resolve()
        }

        const safeEmit = (data: unknown, eventId?: string): boolean => {
          if (isDisposed) {
            return false
          }
          try {
            emit(data)
            return true
          } catch {
            teardown(eventId)
            return false
          }
        }

        const unsubscribe =
          runtime.onPetSpeakDispatched?.((event: ReplayablePetSpeakEvent) => {
            safeEmit(event, event.event_id)
          }) ?? (() => {})

        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            if (isDisposed) {
              return
            }
            safeEmit({ type: 'end' })
            teardown()
          },
          connectionId
        )

        // If client provided additive status during subscribe, report it
        if (params?.status && runtime.handlePetSpeechStatus) {
          void runtime.handlePetSpeechStatus(params.status, connectionId).catch(() => {})
        }

        // 1. Emit ready frame with subscriptionId and epoch
        const epoch = runtime.getPetSpeakEpoch?.()
        if (!safeEmit({ type: 'ready', subscriptionId, epoch })) {
          return
        }

        // 2. Replay missed events if client is catching up
        if (
          params?.last_seen_seq !== undefined &&
          params?.epoch &&
          runtime.getMissedPetSpeakSince
        ) {
          const missed = runtime.getMissedPetSpeakSince(params.last_seen_seq, params.epoch)
          for (const event of missed) {
            if (!safeEmit(event, event.event_id)) {
              return
            }
          }
        }
      })
    }
  }),
  defineMethod({
    name: 'pet.speak.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: PetSpeakUnsubscribeParams,
    handler: async (params, { runtime, connectionId }) => {
      // Why: client-supplied unsubscribe must not tear down streams owned by other or newer connections.
      const unsubscribed = runtime.cleanupSubscriptionIfOwnedByConnection(
        params.subscriptionId,
        connectionId
      )
      return { unsubscribed }
    }
  }),
  defineMethod({
    name: 'pet.speak.accepted',
    permission: 'workspace',
    share: 'not-shared',
    params: PetSpeakAcceptedParams,
    handler: async (params, { runtime }) => {
      if (params.timestamps) {
        runtime.getPetVoiceRelay?.()?.getLogger().logBoundary({
          event_id: params.event_id,
          boundary: 'acceptance_send',
          timestamps: params.timestamps
        })
      }
      if (runtime.handlePetSpeakAccepted) {
        return await runtime.handlePetSpeakAccepted(params.event_id)
      }
      return { accepted: false }
    }
  }),
  defineMethod({
    name: 'pet.speak.complete',
    permission: 'workspace',
    share: 'not-shared',
    params: PetSpeakCompleteParams,
    handler: async (params, { runtime }) => {
      if (params.timestamps || params.reason) {
        runtime
          .getPetVoiceRelay?.()
          ?.getLogger()
          .logBoundary({
            event_id: params.event_id,
            boundary: params.outcome === 'cancelled' ? 'cancellation_send' : 'completion_send',
            reason: params.reason,
            timestamps: params.timestamps
          })
      }
      if (runtime.handlePetSpeakComplete) {
        return params.reason
          ? await runtime.handlePetSpeakComplete(params.event_id, params.outcome, params.reason)
          : await runtime.handlePetSpeakComplete(params.event_id, params.outcome)
      }
      return { completed: false }
    }
  }),
  defineMethod({
    name: 'pet.speak.status',
    permission: 'workspace',
    share: 'not-shared',
    params: PetSpeakStatusParams,
    handler: async (params, { runtime, connectionId }) => {
      if (runtime.handlePetSpeechStatus) {
        return await runtime.handlePetSpeechStatus(params, connectionId)
      }
      return { acknowledged: true }
    }
  })
]
