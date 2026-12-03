/**
 * Server-side data access for shared scan reports.
 *
 * Deliberately NOT a 'use server' module: every export of a 'use server'
 * file becomes a publicly callable Server Action endpoint, which previously
 * let anyone read any scan by id through getSnippetById.
 */
import { db, snippets } from '@codeBeacon/database';
import { eq } from 'drizzle-orm';
import { createClient } from '../../utils/supabase/server';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/**
 * The scan with this id if the viewer may see it: public scans for anyone,
 * private scans only for their owner. Returns null otherwise (or on errors).
 */
export async function getViewableSnippet(id: string) {
  if (!isUuid(id)) return null;
  try {
    const [scan] = await db.select().from(snippets).where(eq(snippets.id, id)).limit(1);
    if (!scan) return null;
    if (scan.isPublic) return { scan, isOwner: false };

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return user?.id === scan.userId ? { scan, isOwner: true } : null;
  } catch (err) {
    console.error('[CodeBeacon DB] getViewableSnippet error:', err);
    return null;
  }
}
