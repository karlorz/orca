export class QualificationAdmissionError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'QualificationAdmissionError'
    this.code = code
  }
}

export function isQualificationAdmissionError(error: unknown): error is QualificationAdmissionError {
  return error instanceof QualificationAdmissionError
}

export function secretFreeErrorMessage(error: unknown): string {
  if (isQualificationAdmissionError(error)) {
    return error.code
  }
  return 'unexpected_error'
}

const SECRET_LIKE =
  /\b(bearer|password|secret|authorization|api[_-]?key|private[_-]?key)\b\s*[:=]\s*\S+/gi

export function redactSecretLike(value: string): string {
  return value.replace(SECRET_LIKE, '[REDACTED]')
}
