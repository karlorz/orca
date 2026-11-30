import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
const VOICE_SETTING_ANCHORS = { speechModel: 'voice-speech-model' } as const

export const getOpenaiTranscriptionSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    targetSectionId: VOICE_SETTING_ANCHORS.speechModel,
    title: translate(
      'auto.components.settings.voice.pane.search.ffaa3efe7c',
      'OpenAI transcription'
    ),
    description: translate(
      'auto.components.settings.voice.pane.search.dcc7846641',
      'Configure the OpenAI API key used for cloud speech-to-text models.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.7640ed9848', 'voice'),
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.3d8b853963', 'speech'),
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.10d45a9fce', 'stt'),
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.04c25a6fb0', 'openai'),
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.2d206de105', 'api key'),
      ...translateSearchKeyword('auto.components.settings.voice.pane.search.f6e0dfa61c', 'cloud'),
      ...translateSearchKeyword(
        'auto.components.settings.voice.pane.search.322d457a0d',
        'transcription'
      )
    ]
  })
)
