import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '../../../../utils/supabase/server';

/** Only allow same-site relative paths (no `//host` or absolute URLs). */
function safeNextPath(raw: string | null): string {
  return raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') ? raw : '/';
}

function authError(origin: string, message: string) {
  return NextResponse.redirect(`${origin}/auth/error?message=${encodeURIComponent(message)}`);
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const next = safeNextPath(searchParams.get('next'));

  // The provider or Supabase can send the user back with an error instead of a code.
  const providerError = searchParams.get('error_description') || searchParams.get('error');
  if (providerError) return authError(origin, providerError);

  const code = searchParams.get('code');
  if (!code) return authError(origin, 'The sign-in link is missing its authorization code.');

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) return authError(origin, error.message);

  return NextResponse.redirect(`${origin}${next}`);
}
