'use client';

import { useState } from 'react';

interface AiGeneratePanelProps {
  language: string;
  languageName: string;
  currentCode: string;
  onGenerated: (code: string, explanation: string) => void;
  onClose: () => void;
}

/**
 * Prompt box for POST /generate (Groq Llama 3.3 code generation).
 * The generated code replaces the editor contents; Ctrl/Cmd+Z in the
 * editor brings the previous code back.
 */
export default function AiGeneratePanel({ language, languageName, currentCode, onGenerated, onClose }: AiGeneratePanelProps) {
  const [prompt, setPrompt] = useState('');
  const [useContext, setUseContext] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<string | null>(null);

  const hasCode = currentCode.trim().length > 0;

  const handleGenerate = async () => {
    if (!prompt.trim()) {
      setError('Describe what the code should do first.');
      return;
    }
    setGenerating(true);
    setError(null);
    setExplanation(null);
    try {
      const response = await fetch('/api/backend/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          language,
          current_code: useContext && hasCode ? currentCode : '',
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(typeof body?.detail === 'string' ? body.detail : `Generation failed (HTTP ${response.status}).`);
        return;
      }
      if (!body?.code) {
        setError('The model returned no code. Try rephrasing the prompt.');
        return;
      }
      const text = String(body.explanation || '');
      setExplanation(text);
      onGenerated(String(body.code), text);
    } catch {
      setError('Could not reach the CodeBeacon API.');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="mx-6 mt-4 border border-purple-800/40 bg-purple-950/15 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold uppercase tracking-wider text-purple-300">
          Generate {languageName} code with AI
        </h3>
        <button type="button" onClick={onClose} className="text-gray-500 hover:text-white text-xs cursor-pointer" title="Close">
          ✕
        </button>
      </div>
      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            handleGenerate();
          }
        }}
        maxLength={4000}
        rows={3}
        placeholder="e.g. Read N and an array, print the length of the longest strictly increasing subsequence in O(N log N)."
        className="w-full bg-black/60 border border-gray-800 rounded-lg p-3 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-purple-500 resize-y"
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className={`flex items-center gap-2 text-xs ${hasCode ? 'text-gray-400' : 'text-gray-600'}`}>
          <input
            type="checkbox"
            checked={useContext && hasCode}
            disabled={!hasCode}
            onChange={(e) => setUseContext(e.target.checked)}
            className="accent-purple-500"
          />
          Send the current editor code as context
        </label>
        <div className="flex items-center gap-3">
          <span className="text-[11px] text-gray-500 hidden sm:inline">Ctrl/⌘ + Enter</span>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating}
            className="text-xs font-semibold text-white bg-purple-600 hover:bg-purple-500 px-4 py-2 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            {generating ? 'Generating…' : 'Generate'}
          </button>
        </div>
      </div>
      {error && <p className="text-xs text-red-300">{error}</p>}
      {explanation && (
        <p className="text-xs text-gray-300">
          <strong className="text-purple-300">Inserted into the editor.</strong> {explanation}{' '}
          <span className="text-gray-500">(Ctrl/⌘ + Z in the editor restores your previous code.)</span>
        </p>
      )}
    </div>
  );
}
