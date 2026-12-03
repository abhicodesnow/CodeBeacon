/**
 * Shared types and constants for the IDE page and its components.
 * Shapes mirror the FastAPI responses (apps/api/main.py, worker.py, sandbox.py).
 */
import type { getSnippetHistory } from '../app/actions';

export const LANGUAGE_NAMES = {
  cpp: 'C++',
  py: 'Python',
  java: 'Java',
  js: 'JavaScript',
  rs: 'Rust',
};

export type LanguageKey = keyof typeof LANGUAGE_NAMES;

export const MONACO_LANGUAGES: Record<LanguageKey, string> = {
  cpp: 'cpp',
  py: 'python',
  java: 'java',
  js: 'javascript',
  rs: 'rust',
};

export const EXTENSION_TO_LANGUAGE: Record<string, LanguageKey> = {
  '.cpp': 'cpp',
  '.py': 'py',
  '.java': 'java',
  '.js': 'js',
  '.rs': 'rs',
  '.rust': 'rs',
};

export const CPP_STANDARD_LABELS: Record<string, string> = { 'c++17': 'C++17', 'c++20': 'C++20', 'c++23': 'C++23' };

export const REVIEW_LABELS: Record<string, string> = {
  'llama-3.3-70b': 'Llama 3.3 Diagnostic Review',
  'local-ast': 'AST Diagnostic Review (offline)',
};

/** The sandbox part of GET /health: what the server can really compile and run. */
export interface SandboxStatus {
  isolated: boolean;
  unisolated_allowed: boolean;
  reason: string | null;
  toolchains: Partial<Record<LanguageKey, boolean>>;
  versions: Partial<Record<LanguageKey, string | null>>;
  cpp_standards: string[];
  default_cpp_standard: string;
}

export interface FunctionHotspot {
  name: string;
  cyclomatic_complexity: number;
  nloc: number;
  tokens: number;
  params: number;
  start_line: number;
  end_line: number;
}

export interface DiagnosticItem {
  line: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface RiskBreakdown {
  cyclomatic_complexity: number;
  nesting_depth: number;
  static_hazards: number;
  code_volume: number;
}

export interface ForensicsMetrics {
  bug_probability: number;
  maintainability_index?: number;
  cyclomatic_complexity?: number;
  max_nesting_depth?: number;
  loc?: number;
  token_count?: number;
  time_complexity?: string;
  space_complexity?: string;
  functions?: FunctionHotspot[];
  diagnostics?: DiagnosticItem[];
  risk_breakdown?: RiskBreakdown;
  warnings?: string[];
  ai_review?: string;
  ai_review_engine?: string;
}

export interface ExecutionResult {
  status: 'success' | 'compile_error' | 'runtime_error' | 'tle' | 'ole' | 'system_error';
  stdout: string;
  stderr: string;
  exit_code: number;
  exec_time_ms: number;
}

/** A saved scan as returned by the getSnippetHistory Server Action. */
export type HistoryItem = Awaited<ReturnType<typeof getSnippetHistory>>[number];

/** Tailwind colour classes for a 0-100 risk score. */
export function riskTone(risk: number): { border: string; text: string; soft: string } {
  if (risk > 50) return { border: 'border-red-900/50 bg-red-900/10', text: 'text-red-500', soft: 'text-red-400' };
  if (risk > 20) return { border: 'border-yellow-900/50 bg-yellow-900/10', text: 'text-yellow-500', soft: 'text-yellow-400' };
  return { border: 'border-green-900/50 bg-green-900/10', text: 'text-green-500', soft: 'text-green-400' };
}
