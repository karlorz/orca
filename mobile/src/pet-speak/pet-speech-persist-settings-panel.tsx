import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useCallback, useEffect, useState } from 'react'
import { AppState, Platform, Pressable, Switch, Text, View } from 'react-native'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { usePetSpeechSettingsStyles } from './pet-speech-settings-styles'
import {
  setPetSpeechKeepHostConnection,
  setPetSpeechKeepWhenNoHost,
  setPetSpeechOverlayWhileSpeaking,
  setPetSpeechPersistEnabled,
  setPetSpeechShowServiceStatusRow,
  type PetSpeechPreferences
} from './pet-speech-preferences'
import {
  applyOverlayWhileSpeakingToggle,
  loadPetSpeechPersistChecklist,
  openPetSpeechPersistChecklistItem,
  persistDependentSwitchEnabled,
  syncPetSpeechPersistSettings
} from './pet-speech-persist-checklist'
import type { PetSpeechPersistChecklist } from '@orca/expo-pet-speech'

export function PetSpeechPersistSettingsPanel({
  prefs,
  onPrefsPatch
}: {
  prefs: PetSpeechPreferences
  onPrefsPatch: (patch: Partial<PetSpeechPreferences>) => void
}) {
  const t = useMobileTranslation()

  const colors = useMobileColors()
  const styles = usePetSpeechSettingsStyles()
  const [checklist, setChecklist] = useState<PetSpeechPersistChecklist | null>(null)

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return
    }
    let active = true
    const refresh = () => {
      void loadPetSpeechPersistChecklist().then((status) => {
        if (active) {
          setChecklist(status)
        }
      })
    }
    refresh()
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') {
        refresh()
      }
    })
    return () => {
      active = false
      subscription.remove()
    }
  }, [])

  const writeAndSync = useCallback(
    async (patch: Partial<PetSpeechPreferences>, write: () => Promise<void>) => {
      onPrefsPatch(patch)
      await write()
      await syncPetSpeechPersistSettings({ ...prefs, ...patch })
    },
    [onPrefsPatch, prefs]
  )

  const handleTogglePersist = useCallback(
    async (persistEnabled: boolean) => {
      await writeAndSync({ persistEnabled }, () => setPetSpeechPersistEnabled(persistEnabled))
    },
    [writeAndSync]
  )

  const handleToggleKeepHostConnection = useCallback(
    async (keepHostConnection: boolean) => {
      if (!persistDependentSwitchEnabled(prefs.persistEnabled)) {
        return
      }
      await writeAndSync({ keepHostConnection }, () =>
        setPetSpeechKeepHostConnection(keepHostConnection)
      )
    },
    [prefs.persistEnabled, writeAndSync]
  )

  const handleToggleKeepWhenNoHost = useCallback(
    async (keepWhenNoHost: boolean) => {
      if (!persistDependentSwitchEnabled(prefs.persistEnabled)) {
        return
      }
      await writeAndSync({ keepWhenNoHost }, () => setPetSpeechKeepWhenNoHost(keepWhenNoHost))
    },
    [prefs.persistEnabled, writeAndSync]
  )

  const handleToggleServiceRow = useCallback(
    async (showServiceStatusRow: boolean) => {
      await writeAndSync({ showServiceStatusRow }, () =>
        setPetSpeechShowServiceStatusRow(showServiceStatusRow)
      )
    },
    [writeAndSync]
  )

  const handleToggleOverlay = useCallback(
    async (overlayWhileSpeaking: boolean) => {
      const wasOn = prefs.overlayWhileSpeaking
      await writeAndSync({ overlayWhileSpeaking }, () =>
        setPetSpeechOverlayWhileSpeaking(overlayWhileSpeaking)
      )
      await applyOverlayWhileSpeakingToggle(overlayWhileSpeaking, wasOn)
    },
    [prefs.overlayWhileSpeaking, writeAndSync]
  )

  const dependentsEnabled = persistDependentSwitchEnabled(prefs.persistEnabled)

  return (
    <>
      <Text style={[styles.groupHeading, styles.inputGroupGap]}>
        {t('fork.pet.speech.persist.settings.panel.f2539f6819', 'PERSIST')}
      </Text>
      <View style={[styles.section, styles.sectionTopGap]}>
        <View style={styles.row}>
          <View style={styles.rowContent}>
            <Text style={styles.rowLabel}>
              {t('fork.pet.speech.persist.settings.panel.d475a6a709', 'Keep after reboot')}
            </Text>
            <Text style={styles.rowSublabel}>
              {t(
                'fork.pet.speech.persist.settings.panel.e8d30326d9',
                'After reboot, tap Resume Pet voice. The service never silent-starts from boot.'
              )}
            </Text>
          </View>
          <Switch
            value={prefs.persistEnabled}
            onValueChange={(v) => void handleTogglePersist(v)}
            trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
            thumbColor={colors.textPrimary}
          />
        </View>
        <View style={styles.row}>
          <View style={styles.rowContent}>
            <Text style={styles.rowLabel}>
              {t('fork.pet.speech.persist.settings.panel.1e59a81424', 'Keep host connection')}
            </Text>
            <Text style={styles.rowSublabel}>
              {t(
                'fork.pet.speech.persist.settings.panel.78a03bcd11',
                'Off by default. Uses more battery than persist-only. Keeps the desktop voice link while locked.'
              )}
            </Text>
          </View>
          <Switch
            value={prefs.keepHostConnection && dependentsEnabled}
            onValueChange={(v) => void handleToggleKeepHostConnection(v)}
            disabled={!dependentsEnabled}
            trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
            thumbColor={colors.textPrimary}
          />
        </View>
        <View style={styles.row}>
          <View style={styles.rowContent}>
            <Text style={styles.rowLabel}>
              {t('fork.pet.speech.persist.settings.panel.35f86541c3', 'Keep when no host')}
            </Text>
            <Text style={styles.rowSublabel}>
              {t(
                'fork.pet.speech.persist.settings.panel.3fa7a9dc9e',
                'Off by default. Off reconnects then releases. On keeps an idle hold with no host.'
              )}
            </Text>
          </View>
          <Switch
            value={prefs.keepWhenNoHost && dependentsEnabled}
            onValueChange={(v) => void handleToggleKeepWhenNoHost(v)}
            disabled={!dependentsEnabled}
            trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
            thumbColor={colors.textPrimary}
          />
        </View>
        <View style={styles.row}>
          <View style={styles.rowContent}>
            <Text style={styles.rowLabel}>
              {t('fork.pet.speech.persist.settings.panel.efe7978efc', 'Show service status row')}
            </Text>
            <Text style={styles.rowSublabel}>
              {t(
                'fork.pet.speech.persist.settings.panel.e0d761ea91',
                'Headuck-style “Pet voice service on” row. Hide without dropping the lock-screen player.'
              )}
            </Text>
          </View>
          <Switch
            value={prefs.showServiceStatusRow}
            onValueChange={(v) => void handleToggleServiceRow(v)}
            trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
            thumbColor={colors.textPrimary}
          />
        </View>
        <View style={styles.row}>
          <View style={styles.rowContent}>
            <Text style={styles.rowLabel}>
              {t('fork.pet.speech.persist.settings.panel.f06d41d997', 'Overlay while speaking')}
            </Text>
            <Text style={styles.rowSublabel}>
              {t(
                'fork.pet.speech.persist.settings.panel.93d76229c6',
                'Ask for draw-over-apps only when this turns on. Deny still speaks via the notification.'
              )}
            </Text>
          </View>
          <Switch
            value={prefs.overlayWhileSpeaking}
            onValueChange={(v) => void handleToggleOverlay(v)}
            trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
            thumbColor={colors.textPrimary}
          />
        </View>
      </View>

      {Platform.OS === 'android' ? (
        <>
          <Text style={[styles.groupHeading, styles.inputGroupGap]}>
            {t('fork.pet.speech.persist.settings.panel.de43512f0a', 'PERSIST CHECKLIST')}
          </Text>
          <View style={[styles.section, styles.sectionTopGap]}>
            <Pressable
              style={({ pressed }) => [styles.testVoiceRow, pressed && styles.rowPressed]}
              onPress={() => {
                void openPetSpeechPersistChecklistItem('notifications')
              }}
            >
              <Text style={styles.testVoiceLabel}>
                {t('fork.pet.speech.persist.settings.panel.3d0c9b37d9', 'Notifications:')}{' '}
                {checklist?.notificationsGranted
                  ? t('fork.pet.speech.persist.settings.panel.dd515d1975', 'granted')
                  : t('fork.pet.speech.persist.settings.panel.c0cea2dd28', 'needed')}
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.testVoiceRow, pressed && styles.rowPressed]}
              onPress={() => {
                void openPetSpeechPersistChecklistItem('battery')
              }}
            >
              <Text style={styles.testVoiceLabel}>
                {t('fork.pet.speech.persist.settings.panel.a85cb38ecf', 'Ignore battery:')}{' '}
                {checklist?.ignoringBattery
                  ? t('fork.pet.speech.persist.settings.panel.8a798890fe', 'yes')
                  : t('fork.pet.speech.persist.settings.panel.57f0e5744c', 'open settings')}
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.testVoiceRow, pressed && styles.rowPressed]}
              onPress={() => {
                void openPetSpeechPersistChecklistItem('lock-channel')
              }}
            >
              <Text style={styles.testVoiceLabel}>
                {t(
                  'fork.pet.speech.persist.settings.panel.09fd8dc818',
                  'Show Pet voice on lock screen'
                )}
              </Text>
            </Pressable>
            {checklist?.canOpenDeviceGuard ? (
              <Pressable
                style={({ pressed }) => [styles.testVoiceRow, pressed && styles.rowPressed]}
                onPress={() => {
                  void openPetSpeechPersistChecklistItem('device-guard')
                }}
              >
                <Text style={styles.testVoiceLabel}>
                  {t(
                    'fork.pet.speech.persist.settings.panel.1b6234e63b',
                    'Open Motorola Device Guard'
                  )}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </>
      ) : null}
    </>
  )
}
