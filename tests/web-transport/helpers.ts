export interface ConnectResult {
  status: number
  /** `name=value` 形态的 cookie，可直接塞进 Cookie 头。 */
  cookie: string | undefined
  setCookie: string | undefined
  location: string | null
}

export async function connectToken(url: string): Promise<ConnectResult> {
  const response = await fetch(url, { redirect: 'manual' })
  const setCookie = response.headers.getSetCookie()[0]
  return {
    status: response.status,
    cookie: setCookie === undefined ? undefined : setCookie.split(';', 1)[0],
    setCookie,
    location: response.headers.get('location'),
  }
}
