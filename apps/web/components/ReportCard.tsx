'use client';

import { REVIEW_LABELS, riskTone, type ForensicsMetrics } from '../src/lib/forensics';

interface ReportCardProps {
  result: number;
  forensics: ForensicsMetrics | null;
  title: string;
  languageName: string;
  refactoring: boolean;
  refactorSummary: string | null;
  onRefactor: () => void;
  onExport: () => void;
  /** Saved scan id; sharing is only possible for saved scans. */
  scanId: string | null;
  scanPublic: boolean;
  sharing: boolean;
  copiedShareLink: boolean;
  onShare: () => void;
  onMakePrivate: () => void;
  onJumpToLine: (line: number) => void;
}

const BREAKDOWN = [
  { key: 'cyclomatic_complexity', label: 'Branching (CCN)', text: 'text-purple-400', bar: 'bg-purple-500' },
  { key: 'nesting_depth', label: 'Nesting Depth', text: 'text-yellow-400', bar: 'bg-yellow-500' },
  { key: 'static_hazards', label: 'Static Hazards', text: 'text-red-400', bar: 'bg-red-500' },
  { key: 'code_volume', label: 'Code Volume', text: 'text-blue-400', bar: 'bg-blue-500' },
] as const;

const sectionTitle = 'text-xs font-bold uppercase tracking-wider text-gray-400 mb-3';
const tile = 'p-5 rounded-xl border border-gray-800/80 bg-black/40 text-center';
const tileTitle = 'text-gray-400 text-[11px] font-bold uppercase tracking-widest mb-1';

/** The analysis results: score tiles, risk breakdown, hotspots, hazards and review. */
export default function ReportCard({
  result,
  forensics,
  title,
  languageName,
  refactoring,
  refactorSummary,
  onRefactor,
  onExport,
  scanId,
  scanPublic,
  sharing,
  copiedShareLink,
  onShare,
  onMakePrivate,
  onJumpToLine,
}: ReportCardProps) {
  const tone = riskTone(result);

  return (
    <div className="mt-8 w-full border border-gray-800/80 bg-[#0d0d0d]/90 rounded-2xl p-6 transition-all duration-500 backdrop-blur-md relative z-20 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800/80 pb-4">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-gray-200">Forensics Report Card</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            {title || 'Untitled Snippet'} • {languageName}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRefactor}
            disabled={refactoring}
            className="text-xs font-semibold text-emerald-300 hover:text-white bg-emerald-950/40 hover:bg-emerald-900/50 border border-emerald-700/50 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            {refactoring ? 'Refactoring...' : '✨ Auto-Fix Hazards'}
          </button>

          {scanId && (
            <button
              type="button"
              onClick={onShare}
              disabled={sharing}
              title={scanPublic ? 'Copy the public link to this report' : 'Make this report public and copy its link'}
              className="text-xs font-semibold text-purple-300 hover:text-white bg-purple-950/40 hover:bg-purple-900/50 border border-purple-700/50 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              {copiedShareLink ? '✓ Public Link Copied!' : scanPublic ? 'Copy Public Link' : 'Share Report Link'}
            </button>
          )}
          {scanId && scanPublic && (
            <button
              type="button"
              onClick={onMakePrivate}
              disabled={sharing}
              title="Turn off the public link"
              className="text-xs font-semibold text-gray-300 hover:text-white bg-gray-900/60 hover:bg-gray-800 border border-gray-700/60 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Make Private
            </button>
          )}

          <button
            type="button"
            onClick={onExport}
            className="text-xs font-semibold text-blue-400 hover:text-blue-300 bg-blue-950/30 hover:bg-blue-950/50 border border-blue-800/50 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer"
          >
            Export JSON Report
          </button>
        </div>
      </div>

      {refactorSummary && (
        <div className="bg-emerald-950/25 border border-emerald-800/50 text-emerald-300 text-xs px-4 py-3 rounded-xl flex items-center justify-between gap-3">
          <span>
            <strong>Auto-Fix:</strong> {refactorSummary}
          </span>
          <span className="text-[11px] text-gray-400 shrink-0">Click &ldquo;Run Diagnostics&rdquo; to re-score</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className={`p-5 rounded-xl border text-center ${tone.border}`}>
          <h3 className={tileTitle}>Bug Probability</h3>
          <span className={`text-4xl font-black tracking-tight ${tone.text}`}>{result}%</span>
        </div>

        <div className={tile}>
          <h3 className={tileTitle}>Maintainability</h3>
          <span className="text-4xl font-black tracking-tight text-blue-400">{forensics?.maintainability_index ?? 'N/A'}</span>
          {forensics?.loc !== undefined && (
            <p className="text-xs text-gray-500 mt-1">
              {forensics.loc} NLOC • {forensics.token_count ?? 0} Tokens
            </p>
          )}
        </div>

        <div className={tile}>
          <h3 className={tileTitle}>Cyclomatic Complexity</h3>
          <span className="text-4xl font-black tracking-tight text-purple-400">{forensics?.cyclomatic_complexity ?? 'N/A'}</span>
          {forensics?.max_nesting_depth !== undefined && (
            <p className="text-xs text-gray-500 mt-1">Nesting Depth: {forensics.max_nesting_depth}</p>
          )}
        </div>

        <div className={tile}>
          <h3 className={tileTitle}>Estimated Big-O</h3>
          <span className="text-2xl font-black tracking-tight text-emerald-400 block mt-1">{forensics?.time_complexity ?? 'O(N)'}</span>
          <p className="text-xs text-gray-500 mt-1">Space: {forensics?.space_complexity ?? 'O(1)'}</p>
        </div>
      </div>

      {forensics?.risk_breakdown && (
        <div className="border-t border-gray-800/80 pt-4">
          <h4 className={sectionTitle}>
            Risk Breakdown <span className="normal-case font-medium text-gray-600">(share of each factor in the heuristic risk formula)</span>
          </h4>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {BREAKDOWN.map(({ key, label, text, bar }) => {
              const value = forensics.risk_breakdown?.[key] ?? 0;
              return (
                <div key={key} className="bg-black/40 border border-gray-800/60 rounded-lg p-3">
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-gray-400">{label}</span>
                    <span className={`${text} font-bold`}>{value}%</span>
                  </div>
                  <div className="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden">
                    <div className={`${bar} h-full`} style={{ width: `${value}%` }}></div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {forensics?.functions && forensics.functions.length > 0 && (
        <div className="border-t border-gray-800/80 pt-4">
          <h4 className={sectionTitle}>Function-Level AST Hotspots (Click to Jump)</h4>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-gray-800 text-gray-400 uppercase">
                  <th className="py-2 px-3">Function</th>
                  <th className="py-2 px-3">Lines</th>
                  <th className="py-2 px-3">CCN</th>
                  <th className="py-2 px-3">NLOC</th>
                  <th className="py-2 px-3">Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/50">
                {forensics.functions.map((fn, i) => (
                  <tr key={`${fn.name}-${i}`} onClick={() => onJumpToLine(fn.start_line)} className="hover:bg-blue-950/20 cursor-pointer transition-colors">
                    <td className="py-2.5 px-3 font-mono font-semibold text-blue-400">{fn.name}</td>
                    <td className="py-2.5 px-3 font-mono text-gray-400">
                      L{fn.start_line}–L{fn.end_line}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded font-bold ${fn.cyclomatic_complexity > 10 ? 'bg-red-900/30 text-red-400' : 'bg-green-900/30 text-green-400'}`}
                      >
                        {fn.cyclomatic_complexity}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-gray-300">{fn.nloc}</td>
                    <td className="py-2.5 px-3 text-gray-400">{fn.tokens}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {forensics?.warnings && forensics.warnings.length > 0 && (
        <div className="border-t border-gray-800/80 pt-4">
          <h4 className={sectionTitle}>Static & AST Forensics</h4>
          <ul className="space-y-2">
            {forensics.warnings.map((warn, idx) => (
              <li key={idx} className="text-sm text-gray-300 flex items-start space-x-2 bg-black/40 px-3.5 py-2.5 rounded-lg border border-gray-800/50">
                <span className="text-blue-400 font-bold">•</span>
                <span>{warn}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {forensics?.ai_review && (
        <div className="border-t border-gray-800/80 pt-4">
          <h4 className="text-xs font-bold uppercase tracking-wider text-purple-400 mb-2">
            {REVIEW_LABELS[forensics.ai_review_engine ?? ''] ?? 'Diagnostic Review'}
          </h4>
          <div className="text-sm text-gray-300 bg-purple-950/15 border border-purple-800/40 rounded-xl p-4 whitespace-pre-wrap">
            {forensics.ai_review}
          </div>
        </div>
      )}
    </div>
  );
}
