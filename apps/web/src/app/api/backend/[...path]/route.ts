import type { NextRequest } from 'next/server';

/**
 * Server-side proxy from the browser to the CodeBeacon FastAPI service.
 *
 * The browser only ever calls /api/backend/<endpoint> on this app. This
 * handler forwards allow-listed endpoints to BACKEND_URL and attaches the
 * shared CODEBEACON_API_KEY, which therefore never reaches the client.
 */

const BACKEND_URL = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const API_KEY = process.env.CODEBEACON_API_KEY;

const POST_ENDPOINTS = new Set(['analyze', 'execute', 'refactor', 'generate']);
const GET_ENDPOINTS = new Set(['health']);
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export const dynamic = 'force-dynamic';
// Compilation + execution can take ~30s in the worst case.
export const maxDuration = 60;

async function forward(request: NextRequest, endpoint: string, method: 'GET' | 'POST') {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (API_KEY) headers.set('x-codebeacon-key', API_KEY);
  // The API rate-limits per end user; it trusts this header only alongside the API key.
  // On Vercel (and most reverse proxies) the first X-Forwarded-For entry is the client.
  const clientIp =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip')?.trim() || '';
  if (clientIp) headers.set('x-codebeacon-client-ip', clientIp.slice(0, 64));

  let body: string | undefined;
  if (method === 'POST') {
    body = await request.text();
    if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
      return Response.json({ detail: 'Request body too large.' }, { status: 413 });
    }
  }

  try {
    const upstream = await fetch(`${BACKEND_URL}/${endpoint}`, {
      method,
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(55_000),
    });
    const responseHeaders = new Headers({ 'content-type': upstream.headers.get('content-type') ?? 'application/json' });
    const retryAfter = upstream.headers.get('retry-after');
    if (retryAfter) responseHeaders.set('retry-after', retryAfter);
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return Response.json(
      { detail: `The CodeBeacon API is unreachable at ${BACKEND_URL}. Is it running?` },
      { status: 502 },
    );
  }
}

export async function POST(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const endpoint = (await ctx.params).path.join('/');
  if (!POST_ENDPOINTS.has(endpoint)) {
    return Response.json({ detail: 'Not found.' }, { status: 404 });
  }
  return forward(request, endpoint, 'POST');
}

export async function GET(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const endpoint = (await ctx.params).path.join('/');
  if (!GET_ENDPOINTS.has(endpoint)) {
    return Response.json({ detail: 'Not found.' }, { status: 404 });
  }
  return forward(request, endpoint, 'GET');
}
