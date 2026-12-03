'use client';

import { useRef } from 'react';
import { CPP_STANDARD_LABELS, LANGUAGE_NAMES, type LanguageKey, type SandboxStatus } from '../src/lib/forensics';

interface EditorToolbarProps {
  language: LanguageKey;
  onLanguageChange: (language: LanguageKey) => void;
  cppStd: string;
  onCppStdChange: (std: string) => void;
  sandboxStatus: SandboxStatus | null;
  onImportFile: (file: File) => void;
  showGenerate: boolean;
  onToggleGenerate: () => void;
  showTerminal: boolean;
  onToggleTerminal: () => void;
}

const Chevron = ({ tone }: { tone: string }) => (
  <div className={`pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 ${tone}`}>
    <svg className="fill-current h-4 w-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
      <path d="M9.293 12.95l.707.707L15.657 8l-1.414-1.414L10 10.828 5.757 6.586 4.343 8z" />
    </svg>
  </div>
);

/** Language, real toolchain version / C++ standard, file import, AI and terminal toggles. */
export default function EditorToolbar({
  language,
  onLanguageChange,
  cppStd,
  onCppStdChange,
  sandboxStatus,
  onImportFile,
  showGenerate,
  onToggleGenerate,
  showTerminal,
  onToggleTerminal,
}: EditorToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toolchainVersion = sandboxStatus?.versions?.[language] ?? null;
  const toolchainMissing = sandboxStatus ? sandboxStatus.toolchains?.[language] === false : false;
  const executionDisabled = sandboxStatus ? !sandboxStatus.isolated && !sandboxStatus.unisolated_allowed : false;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 bg-black/50 px-6 py-4 border-b border-gray-800/60 rounded-t-2xl">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <select
            value={language}
            onChange={(e) => onLanguageChange(e.target.value as LanguageKey)}
            aria-label="Language"
            className="appearance-none bg-[#1a1a1a] border border-gray-700 text-gray-200 text-sm font-medium rounded-md pl-4 pr-10 py-2 focus:outline-none focus:border-blue-500 transition-colors cursor-pointer"
          >
            {Object.entries(LANGUAGE_NAMES).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
          <Chevron tone="text-gray-400" />
        </div>

        {language === 'cpp' ? (
          <div className="relative" title="C++ language standard passed to g++ (-std=...)">
            <select
              value={cppStd}
              onChange={(e) => onCppStdChange(e.target.value)}
              aria-label="C++ standard"
              className="appearance-none bg-[#1a1a1a] border border-gray-700 text-gray-400 text-sm font-medium rounded-md pl-4 pr-10 py-2 focus:outline-none focus:border-blue-500 transition-colors cursor-pointer"
            >
              {(sandboxStatus?.cpp_standards ?? ['c++17', 'c++20', 'c++23']).map((std) => (
                <option key={std} value={std}>
                  {CPP_STANDARD_LABELS[std] ?? std}
                  {toolchainVersion ? ` · ${toolchainVersion}` : ''}
                </option>
              ))}
            </select>
            <Chevron tone="text-gray-500" />
          </div>
        ) : (
          <span
            className={`text-sm font-medium rounded-md px-4 py-2 border ${toolchainMissing ? 'text-red-300 border-red-900/60 bg-red-950/20' : 'text-gray-400 border-gray-700 bg-[#1a1a1a]'}`}
            title="Runtime installed on the CodeBeacon server"
          >
            {toolchainMissing ? `${LANGUAGE_NAMES[language]}: not installed on server` : (toolchainVersion ?? LANGUAGE_NAMES[language])}
          </span>
        )}

        {executionDisabled && (
          <span
            className="text-[11px] font-semibold text-yellow-300 border border-yellow-800/60 bg-yellow-950/20 rounded-md px-3 py-2"
            title={sandboxStatus?.reason ?? undefined}
          >
            Code Run disabled: sandbox isolation unavailable on server
          </span>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".cpp,.py,.java,.js,.rs,.rust"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onImportFile(file);
            e.target.value = '';
          }}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center space-x-2 text-xs font-semibold text-gray-200 hover:text-white bg-[#1a1a1a] hover:bg-[#252525] border border-gray-700 hover:border-blue-500/60 px-3.5 py-2 rounded-md transition-colors cursor-pointer"
          title="Import or drag & drop a .cpp, .py, .java, .js, .rs, or .rust file"
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          <span>Import File</span>
        </button>

        <button
          type="button"
          onClick={onToggleGenerate}
          className={`text-xs font-semibold px-3.5 py-2 rounded-md border transition-colors cursor-pointer ${showGenerate ? 'text-white bg-purple-700/60 border-purple-500/70' : 'text-purple-300 hover:text-white bg-purple-950/40 hover:bg-purple-900/50 border-purple-700/50'}`}
          title="Generate code from a description (Groq Llama 3.3)"
        >
          ✨ AI Generate
        </button>
      </div>

      <button
        type="button"
        onClick={onToggleTerminal}
        className="text-xs font-semibold text-gray-300 hover:text-white bg-[#161616] hover:bg-[#222] border border-gray-700 px-3.5 py-2 rounded-lg transition-colors cursor-pointer"
      >
        {showTerminal ? 'Hide I/O Terminal' : 'Open I/O Terminal'}
      </button>
    </div>
  );
}
