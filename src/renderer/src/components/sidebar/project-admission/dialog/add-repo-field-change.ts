export function changeAddRepoField<T>(
  setValue: (value: T) => void,
  clearError: (error: null) => void
): (value: T) => void {
  return (value) => {
    setValue(value)
    clearError(null)
  }
}
