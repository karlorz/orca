import type { OrcaRuntimeService } from '../../orca-runtime'
import { PetVoiceRelay } from '../../pet-voice-relay'
import { PetVoiceSubscriptionTracker } from '../../pet-voice-subscription-tracker'

export function attachRuntimePetVoice(
  runtime: OrcaRuntimeService,
  platform: NodeJS.Platform,
  petVoiceRelay?: PetVoiceRelay
): PetVoiceRelay | null {
  let relay: PetVoiceRelay | null = null
  if (platform === 'darwin') {
    relay =
      petVoiceRelay ??
      new PetVoiceRelay({
        onSpeak: (event) => {
          runtime.dispatchPetSpeak?.(event)
        }
      })
  } else if (petVoiceRelay) {
    relay = petVoiceRelay
  }
  if (relay) {
    const connectedRelay = relay
    runtime.setPetVoiceRelay?.(connectedRelay)
    runtime.setPetSpeakAcceptedHandler?.(async (eventId) => {
      return await connectedRelay.sendSpeakAccepted(eventId)
    })
    runtime.setPetSpeakCompleteHandler?.(async (eventId, outcome, reason) => {
      await connectedRelay.sendSpeakComplete(eventId, outcome, reason)
      return { completed: true }
    })
    const tracker = new PetVoiceSubscriptionTracker({
      initialNotification: true,
      onPresenceChange: (activeCount) => {
        void connectedRelay.onVoiceSubscriptionPresenceChange(activeCount)
      }
    })
    runtime.setPetVoiceSubscriptionTracker?.(tracker)
  }
  return relay
}
