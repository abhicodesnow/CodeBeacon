import { pgTable, uuid, text, integer, real, jsonb, timestamp, index, boolean } from "drizzle-orm/pg-core";

export interface FunctionHotspotRow {
  name: string;
  cyclomatic_complexity: number;
  nloc: number;
  tokens: number;
  params: number;
  start_line: number;
  end_line: number;
}

export interface DiagnosticRow {
  line: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface RiskBreakdownRow {
  cyclomatic_complexity: number;
  nesting_depth: number;
  static_hazards: number;
  code_volume: number;
}

export const snippets = pgTable(
  "snippets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // Supabase auth user id (auth.users.id is a uuid).
    userId: uuid("user_id").notNull(),
    title: text("title").notNull(),
    code: text("code").notNull(),
    language: text("language").notNull(),
    // 0-100 with one decimal place, as returned by the API.
    bugProbability: real("bug_probability").notNull(),
    maintainabilityIndex: real("maintainability_index"),
    cyclomaticComplexity: integer("cyclomatic_complexity"),
    timeComplexity: text("time_complexity"),
    spaceComplexity: text("space_complexity"),
    warnings: jsonb("warnings").$type<string[]>().default([]),
    functions: jsonb("functions").$type<FunctionHotspotRow[]>().default([]),
    diagnostics: jsonb("diagnostics").$type<DiagnosticRow[]>().default([]),
    riskBreakdown: jsonb("risk_breakdown").$type<RiskBreakdownRow>(),
    aiReview: text("ai_review"),
    // Share links (/scan/[id]) only work for the owner until this is turned on.
    isPublic: boolean("is_public").default(false).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    userHistoryIdx: index("snippets_user_id_created_at_idx").on(table.userId, table.createdAt),
  }),
);
