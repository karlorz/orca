import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import {
  buildTimeMobileUpdateRepo,
  isAllowedMobileUpdateRepo,
  MOBILE_UPDATE_REPO_ALLOW_LIST
} from '../app-update/update-repo'
import {
  loadAppUpdateRepoOverride,
  saveAppUpdateRepoOverride
} from '../storage/app-update-preferences'
import { useThemedStyles } from '../theme/themed-styles'
import { troubleshootScreenStylesSheet } from './troubleshoot-screen-styles'

/**
 * Development-only: points the Android updater at another repo from the fixed allow-list in
 * `app-update/update-repo.ts` (no free-form input). `app/troubleshoot.tsx` mounts it behind
 * `__DEV__`, and `app-update-runtime.ts` reads the stored value only in a development build, so a
 * release APK keeps the build default even if a value was left behind. A change applies from the
 * next update check.
 */
export function UpdateRepoOverrideRow() {
  const t = useMobileTranslation()

  const styles = useThemedStyles(troubleshootScreenStylesSheet)
  const buildRepo = buildTimeMobileUpdateRepo()
  const [override, setOverride] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    void loadAppUpdateRepoOverride().then((stored) => {
      if (!stale) {
        setOverride(isAllowedMobileUpdateRepo(stored) ? stored : null)
      }
    })
    return () => {
      stale = true
    }
  }, [])

  // Choosing the build default stores nothing, so "reset" and "pick the default" are one state.
  const choose = (repo: string | null) => {
    const next = repo === null || repo === buildRepo ? null : repo
    setError(null)
    void saveAppUpdateRepoOverride(next)
      .then(() => setOverride(next))
      .catch(() => setError('Could not save the update source'))
  }

  const effective = override ?? buildRepo
  return (
    <View>
      <SectionHeader
        title={t('fork.update.repo.override.row.fd81cbfa39', 'Update source (development)')}
      />
      <ListGroup style={styles.group}>
        {MOBILE_UPDATE_REPO_ALLOW_LIST.map((repo) => (
          <ListRow
            key={repo}
            title={repo}
            value={repo === buildRepo ? 'default' : undefined}
            selected={repo === effective}
            testID={`update-repo-option-${repo}`}
            onPress={() => choose(repo)}
          />
        ))}
        {error ? <ListRow title={error} destructive wrapTitle /> : null}
      </ListGroup>
      <Pressable
        style={({ pressed }) => [
          styles.diagnosticButton,
          pressed && styles.diagnosticButtonPressed,
          override === null && styles.diagnosticButtonDisabled
        ]}
        testID="update-repo-override-reset"
        onPress={() => choose(null)}
        disabled={override === null}
      >
        <Text style={styles.diagnosticButtonLabel}>
          {t('fork.update.repo.override.row.bc5b45ae7b', 'Reset to default')}
        </Text>
      </Pressable>
    </View>
  )
}
