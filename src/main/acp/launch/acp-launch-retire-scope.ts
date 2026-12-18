export type AcpSharedServerRetireScope =
  | 'direct'
  | 'all'
  | 'auth'
  | { accountKey: string }
  | { exceptAccountKey: string }

/** Whether a process login identity falls under a login-invalidation retirement scope. */
export function matchesSharedServerRetireIdentity(
  accountKey: string | undefined,
  hasLoginRevision: boolean,
  scope: AcpSharedServerRetireScope
): boolean {
  if (scope === 'auth') {
    return true
  }
  if (scope === 'direct') {
    return hasLoginRevision
  }
  if (scope === 'all') {
    return accountKey !== undefined || hasLoginRevision
  }
  if ('accountKey' in scope) {
    return accountKey === scope.accountKey
  }
  return (accountKey !== undefined || hasLoginRevision) && accountKey !== scope.exceptAccountKey
}

/** Where preparation left a login several saved accounts share (`AcpLaunchAccount`): `key` is the
 *  account the launch runs on, `target` the selection it prepared for, `failure` why they differ. */
export type AcpPreparedLogin = { key: string; target: string; failure?: string }
/** `foreign`: the launch runs on another home or credential store than the login saved accounts
 *  swap, so none names its login and no switch moves it. */
export type AcpPreparedAccount = AcpPreparedLogin | { foreign: true }
