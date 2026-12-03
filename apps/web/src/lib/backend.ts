/**
 * Browser-side calls to the CodeBeacon API.
 *
 * Everything goes through the web app's server-side proxy (/api/backend/*),
 * which adds the shared API key. There is deliberately no direct
 * http://127.0.0.1:8000 fallback: in production that would target the
 * visitor's own machine.
 */
export async function postBackend(endpoint: string, payload: unknown): Promise<Response> {
  return fetch(`/api/backend${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** The API's `detail` message for a failed response (429 rate limit, 400, 503, ...). */
export async function backendError(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null);
  return typeof body?.detail === 'string' ? body.detail : `${fallback} (HTTP ${response.status})`;
}
