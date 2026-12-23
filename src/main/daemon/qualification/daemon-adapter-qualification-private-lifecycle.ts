import { QualificationAdmissionError } from './daemon-adapter-qualification-errors'

export function unsupportedPrivateLifecycle(): never {
  throw new QualificationAdmissionError(
    'private_lifecycle_unsupported',
    'private_lifecycle_unsupported'
  )
}
