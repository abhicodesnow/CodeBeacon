'use server';

import { db } from '@codeBeacon/database';
import {
  snippets,
  type FunctionHotspotRow,
  type DiagnosticRow,
  type RiskBreakdownRow,
} from '@codeBeacon/database/schema';
import { eq, desc, and } from 'drizzle-orm';
import { createClient } from '../../utils/supabase/server';
import { isUuid } from '../lib/snippets';

export async function saveSnippetAnalysis(data: {
  title: string;
  code: string;
  language: string;
  bugProbability: number;
  maintainabilityIndex?: number;
  cyclomaticComplexity?: number;
  timeComplexity?: string;
  spaceComplexity?: string;
  warnings?: string[];
  functions?: FunctionHotspotRow[];
  diagnostics?: DiagnosticRow[];
  riskBreakdown?: RiskBreakdownRow;
  aiReview?: string;
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return { ok: false, error: 'Unauthorized', id: null };

    const [inserted] = await db
      .insert(snippets)
      .values({
        userId: user.id,
        title: data.title,
        code: data.code,
        language: data.language,
        bugProbability: Number(data.bugProbability) || 0,
        maintainabilityIndex: data.maintainabilityIndex ?? null,
        cyclomaticComplexity: data.cyclomaticComplexity ?? null,
        timeComplexity: data.timeComplexity ?? null,
        spaceComplexity: data.spaceComplexity ?? null,
        warnings: data.warnings ?? [],
        functions: data.functions ?? [],
        diagnostics: data.diagnostics ?? [],
        riskBreakdown: data.riskBreakdown ?? null,
        aiReview: data.aiReview ?? null,
      })
      .returning({ id: snippets.id });

    return { ok: true, id: inserted?.id ?? null };
  } catch (err) {
    console.error('[CodeBeacon DB] saveSnippetAnalysis error:', err);
    return { ok: false, id: null };
  }
}

export async function getSnippetHistory() {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return [];

    const userSnippets = await db
      .select()
      .from(snippets)
      .where(eq(snippets.userId, user.id))
      .orderBy(desc(snippets.createdAt));

    return userSnippets;
  } catch (err) {
    console.error('[CodeBeacon DB] getSnippetHistory error:', err);
    return [];
  }
}

/** Owner-only: make a saved scan's /scan/[id] link public or private again. */
export async function setSnippetVisibility(snippetId: string, isPublic: boolean) {
  try {
    if (!isUuid(snippetId)) return { ok: false };
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return { ok: false };

    const updated = await db
      .update(snippets)
      .set({ isPublic: Boolean(isPublic) })
      .where(and(eq(snippets.id, snippetId), eq(snippets.userId, user.id)))
      .returning({ id: snippets.id, isPublic: snippets.isPublic });

    return updated.length ? { ok: true, isPublic: updated[0].isPublic } : { ok: false };
  } catch (err) {
    console.error('[CodeBeacon DB] setSnippetVisibility error:', err);
    return { ok: false };
  }
}

export async function deleteSnippet(snippetId: string) {
  try {
    if (!isUuid(snippetId)) return { ok: false };
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return { ok: false };

    const deleted = await db
      .delete(snippets)
      .where(and(eq(snippets.id, snippetId), eq(snippets.userId, user.id)))
      .returning({ id: snippets.id });
    return { ok: deleted.length > 0 };
  } catch (err) {
    console.error('[CodeBeacon DB] deleteSnippet error:', err);
    return { ok: false };
  }
}