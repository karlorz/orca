import { SettingsRow } from './form-controls/SettingsFormControls'
import { Switch } from '../ui/switch'
import { translate } from '@/i18n/i18n'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import {
  isMacSpeechSelected,
  resolveMacSpeechToggleUpdates
} from '../../../../shared/voice-dictation-selection'

type VoiceMacSpeechSectionProps = {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

export function VoiceMacSpeechSection({
  voiceSettings,
  onUpdateVoiceSettings
}: VoiceMacSpeechSectionProps): React.JSX.Element {
  const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
  const checked = isMac && isMacSpeechSelected(voiceSettings)
  const disabled = !voiceSettings.enabled || !isMac

  return (
    <SettingsRow
      label={translate('auto.components.settings.VoicePane.useMacSpeech', 'Use Mac speech')}
      description={translate(
        'auto.components.settings.VoicePane.useMacSpeechDesc',
        'Use built-in Apple Speech. Language follows System Dictation. Speech Model is locked while this is on.'
      )}
      control={
        <Switch
          checked={checked}
          aria-label={translate(
            'auto.components.settings.VoicePane.useMacSpeech',
            'Use Mac speech'
          )}
          disabled={disabled}
          onCheckedChange={(nextChecked) => {
            onUpdateVoiceSettings(resolveMacSpeechToggleUpdates(voiceSettings, nextChecked))
          }}
        />
      }
    />
  )
}
