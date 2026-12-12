import { session } from 'electron'
import { fetchWithProxyLogin } from './host/electron-proxy-login-fetch'
import { assertHomeUpdateUrl, type HomeUpdateFetch } from './home-appimage-release-request'

export const fetchHomeUpdateViaElectron: HomeUpdateFetch = async (url, init) => {
  assertHomeUpdateUrl(url)
  return fetchWithProxyLogin(
    new Request(url, { ...init, credentials: 'omit' }),
    session.defaultSession
  )
}
