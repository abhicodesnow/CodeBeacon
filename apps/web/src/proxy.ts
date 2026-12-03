import type { NextRequest } from 'next/server';
import { updateSession } from '../utils/supabase/proxy';

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // Skip static assets, image optimization and the API proxy (which needs no session).
    '/((?!_next/static|_next/image|favicon.ico|api/backend|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
