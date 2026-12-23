/** Never trust CDN/catalogue destinations with an account credential. */
export function credentialHeadersFor(url: string, apiOrigin: string, headers: Record<string, string>): Record<string, string> {
  try {
    const api = new URL(apiOrigin);
    const target = new URL(url, api);
    return /^https?:$/.test(target.protocol) && !target.username && !target.password && target.origin === api.origin ? headers : {};
  } catch {
    return {};
  }
}
