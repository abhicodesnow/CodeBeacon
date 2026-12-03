'use client';

import type { ExecutionResult } from '../src/lib/forensics';

interface IoTerminalProps {
  stdin: string;
  onStdinChange: (value: string) => void;
  executing: boolean;
  execResult: ExecutionResult | null;
}

function outputText(executing: boolean, result: ExecutionResult | null): string {
  if (executing) return 'Compiling & running in isolated sandbox...';
  if (!result) return "Click 'Run Code' to execute against stdin.";
  return `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}` || '(No output)';
}

/** Custom stdin and the sandbox's stdout/stderr, status and run time. */
export default function IoTerminal({ stdin, onStdinChange, executing, execResult }: IoTerminalProps) {
  return (
    <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4 bg-black/60 border border-gray-800/80 rounded-xl p-4 relative z-20">
      <div className="flex flex-col">
        <label htmlFor="cb-stdin" className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-2">
          Custom Input (stdin)
        </label>
        <textarea
          id="cb-stdin"
          value={stdin}
          onChange={(e) => onStdinChange(e.target.value)}
          placeholder="Paste competitive programming test case input here..."
          className="w-full h-28 bg-[#0a0a0a] border border-gray-800 rounded-lg p-3 text-xs font-mono text-gray-200 focus:outline-none focus:border-blue-500 resize-none"
        />
      </div>
      <div className="flex flex-col">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-bold uppercase tracking-wider text-gray-400">Sandbox Output (stdout / stderr)</span>
          {execResult && (
            <span
              data-testid="exec-status"
              className={`text-[11px] font-mono px-2 py-0.5 rounded ${execResult.status === 'success' ? 'bg-green-900/30 text-green-400' : 'bg-red-900/30 text-red-400'}`}
            >
              {execResult.status.toUpperCase()} • {execResult.exec_time_ms} ms
            </span>
          )}
        </div>
        <pre
          data-testid="exec-output"
          className="w-full h-28 bg-[#0a0a0a] border border-gray-800 rounded-lg p-3 text-xs font-mono overflow-y-auto whitespace-pre-wrap text-gray-300"
        >
          {outputText(executing, execResult)}
        </pre>
      </div>
    </div>
  );
}
