import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import type { AutomationDraft } from './AutomationEditorDialog'

export function AutomationForkLaunchFields({
  draft,
  onDraftChange
}: {
  draft: AutomationDraft
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}) {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-3">
      {draft.agentId === 'grok' ? (
        <Field
          labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
          label={t(
            'auto.components.automations.AutomationModelField.agentProfile',
            'Agent profile'
          )}
        >
          <Select
            value={draft.agentProfile ?? 'default'}
            onValueChange={(value) =>
              onDraftChange((current) => ({
                ...current,
                agentProfile: value === 'minimal' ? 'minimal' : null
              }))
            }
          >
            <SelectTrigger className="h-9 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">
                {t(
                  'auto.components.automations.AutomationModelField.agentDefault',
                  'Agent default'
                )}
              </SelectItem>
              <SelectItem value="minimal">
                {t('auto.components.automations.AutomationModelField.minimal', 'Minimal')}
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      <Field
        labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
        label={t('auto.components.automations.AutomationEditorDialog.agentFlags', 'Agent flags')}
      >
        <Input
          value={draft.agentFlags ?? ''}
          spellCheck={false}
          autoComplete="off"
          variant="code"
          className="h-9"
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, agentFlags: event.target.value }))
          }
        />
      </Field>
    </div>
  )
}
