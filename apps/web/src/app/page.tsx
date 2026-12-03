'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import UserWidget from '../../components/UserWidget';
import AiGeneratePanel from '../../components/AiGeneratePanel';
import CodeEditor, { type CodeEditorHandle } from '../../components/CodeEditor';
import EditorToolbar from '../../components/EditorToolbar';
import HistorySidebar from '../../components/HistorySidebar';
import IoTerminal from '../../components/IoTerminal';
import ParallaxBackground from '../../components/ParallaxBackground';
import ReportCard from '../../components/ReportCard';
import { saveSnippetAnalysis, getSnippetHistory, deleteSnippet, setSnippetVisibility } from './actions';
import { createClient } from '../../utils/supabase/client';
import { useEditorPrefs } from '../lib/editorPrefs';
import { backendError, postBackend } from '../lib/backend';
import {
  CPP_STANDARD_LABELS,
  EXTENSION_TO_LANGUAGE,
  LANGUAGE_NAMES,
  type ExecutionResult,
  type ForensicsMetrics,
  type HistoryItem,
  type LanguageKey,
  type SandboxStatus,
} from '../lib/forensics';

export default function CodeBeaconIde() {
  // Editor content
  const [title, setTitle] = useState('');
  const [code, setCode] = useState('');
  const [language, setLanguage] = useState<LanguageKey>('cpp');
  const [cppStd, setCppStd] = useState('c++20');
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null);

  // Analysis, auto-fix and sharing
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<number | null>(null);
  const [forensics, setForensics] = useState<ForensicsMetrics | null>(null);
  const [refactoring, setRefactoring] = useState(false);
  const [refactorSummary, setRefactorSummary] = useState<string | null>(null);
  const [currentScanId, setCurrentScanId] = useState<string | null>(null);
  const [currentScanPublic, setCurrentScanPublic] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [copiedShareLink, setCopiedShareLink] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Execution
  const [showTerminal, setShowTerminal] = useState(false);
  const [stdin, setStdin] = useState('');
  const [executing, setExecuting] = useState(false);
  const [execResult, setExecResult] = useState<ExecutionResult | null>(null);

  // Layout
  const [showGenerate, setShowGenerate] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Account
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [sessionUser, setSessionUser] = useState<User | null>(null);

  // Vim mode, word wrap, minimap and font size, persisted in localStorage.
  const editorPrefs = useEditorPrefs();
  const editorHandle = useRef<CodeEditorHandle | null>(null);
  const vimStatusRef = useRef<HTMLDivElement | null>(null);

  // Parallax background: CSS variables updated in an animation frame, so mouse
  // movement never re-renders the page.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const parallaxFrame = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (parallaxFrame.current !== null) cancelAnimationFrame(parallaxFrame.current);
    },
    []
  );

  // Real compiler/runtime versions and sandbox state.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/backend/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (cancelled || !body?.sandbox) return;
        const status = body.sandbox as SandboxStatus;
        setSandboxStatus(status);
        if (status.default_cpp_standard) setCppStd(status.default_cpp_standard);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Signed-in user and their saved scans.
  useEffect(() => {
    let isMounted = true;
    let subscription: { unsubscribe: () => void } | null = null;

    const loadHistory = () =>
      getSnippetHistory()
        .then((rows) => {
          if (isMounted && Array.isArray(rows)) setHistory(rows);
        })
        .catch((err) => console.warn('History fetch skipped:', err));

    const init = async () => {
      try {
        const supabase = createClient();
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!isMounted) return;
        if (session?.user) {
          setSessionUser(session.user);
          loadHistory();
        }
        const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
          if (!isMounted) return;
          if (nextSession?.user) {
            setSessionUser(nextSession.user);
            loadHistory();
          } else {
            setSessionUser(null);
            setHistory([]);
          }
        });
        subscription = data.subscription;
      } catch (err) {
        console.warn('Supabase init skipped:', err);
      }
    };

    init();
    return () => {
      isMounted = false;
      subscription?.unsubscribe();
    };
  }, []);

  useEffect(() => {
    document.body.style.overflow = isFullscreen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [isFullscreen]);

  const toolchainVersion = sandboxStatus?.versions?.[language] ?? null;
  const toolchainLabel =
    language === 'cpp'
      ? `${toolchainVersion ?? 'g++'} (${CPP_STANDARD_LABELS[cppStd] ?? cppStd})`
      : (toolchainVersion ?? LANGUAGE_NAMES[language]);

  /** Forget the current report (new code was loaded or generated). */
  const resetReport = () => {
    setForensics(null);
    setResult(null);
    setCurrentScanId(null);
    setCurrentScanPublic(false);
    setRefactorSummary(null);
    setError(null);
  };

  const processSelectedFile = (file: File) => {
    const dotIndex = file.name.lastIndexOf('.');
    const ext = dotIndex !== -1 ? file.name.slice(dotIndex).toLowerCase() : '';
    const detectedLang = EXTENSION_TO_LANGUAGE[ext];
    if (!detectedLang) {
      setError(`Unsupported file "${file.name}". Only .cpp, .py, .java, .js, .rs, and .rust files are allowed.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result;
      if (typeof content === 'string') {
        resetReport();
        setLanguage(detectedLang);
        setTitle(file.name);
        setCode(content);
      }
    };
    reader.onerror = () => setError(`Failed to read "${file.name}" from local storage.`);
    reader.readAsText(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) processSelectedFile(file);
  };

  const handleExportReport = () => {
    if (!forensics) return;
    const reportPayload = {
      title: title || 'Untitled Snippet',
      language: LANGUAGE_NAMES[language],
      compiler: toolchainLabel,
      exportedAt: new Date().toISOString(),
      metrics: forensics,
      code,
    };
    const blob = new Blob([JSON.stringify(reportPayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(title || 'codebeacon-report').replace(/[^a-z0-9_-]/gi, '_')}.forensics.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const updateHistoryVisibility = (id: string, isPublic: boolean) =>
    setHistory((prev) => prev.map((item) => (item.id === id ? { ...item, isPublic } : item)));

  // Share links are opt-in: sharing makes the saved report public, then copies its URL.
  const handleCopyShareLink = async () => {
    if (!currentScanId) return;
    setSharing(true);
    try {
      if (!currentScanPublic) {
        const res = await setSnippetVisibility(currentScanId, true);
        if (!res?.ok) {
          setError('Could not make this report public. Are you still signed in?');
          return;
        }
        setCurrentScanPublic(true);
        updateHistoryVisibility(currentScanId, true);
      }
      const url = `${window.location.origin}/scan/${currentScanId}`;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        window.prompt('Copy this public report link:', url);
      }
      setCopiedShareLink(true);
      setTimeout(() => setCopiedShareLink(false), 2500);
    } finally {
      setSharing(false);
    }
  };

  const handleMakePrivate = async () => {
    if (!currentScanId) return;
    setSharing(true);
    try {
      const res = await setSnippetVisibility(currentScanId, false);
      if (!res?.ok) {
        setError('Could not make this report private. Are you still signed in?');
        return;
      }
      setCurrentScanPublic(false);
      updateHistoryVisibility(currentScanId, false);
    } finally {
      setSharing(false);
    }
  };

  const handleRefactorCode = async () => {
    if (!code.trim()) return;
    setRefactoring(true);
    setRefactorSummary(null);
    try {
      const response = await postBackend('/refactor', { code, language, warnings: forensics?.warnings || [] });
      if (!response.ok) {
        setError(await backendError(response, 'Auto-fix failed'));
        return;
      }
      const data = await response.json();
      if (data.refactored_code) {
        setCode(data.refactored_code);
        setRefactorSummary(data.summary || 'Applied automated safety fixes.');
      }
    } catch {
      setError('Could not reach the CodeBeacon API to run the auto-fix.');
    } finally {
      setRefactoring(false);
    }
  };

  const handleLoadHistoryItem = (item: HistoryItem) => {
    setRefactorSummary(null);
    setError(null);
    setCurrentScanId(item.id || null);
    setCurrentScanPublic(Boolean(item.isPublic));
    setTitle(item.title || 'Untitled Scan');
    setCode(item.code || '');
    if (item.language in LANGUAGE_NAMES) setLanguage(item.language as LanguageKey);
    const prob = Number(item.bugProbability) || 0;
    setResult(prob);
    setForensics({
      bug_probability: prob,
      maintainability_index: item.maintainabilityIndex ?? undefined,
      cyclomatic_complexity: item.cyclomaticComplexity ?? undefined,
      time_complexity: item.timeComplexity ?? undefined,
      space_complexity: item.spaceComplexity ?? undefined,
      warnings: Array.isArray(item.warnings) ? item.warnings : undefined,
      functions: Array.isArray(item.functions) ? item.functions : undefined,
      diagnostics: Array.isArray(item.diagnostics) ? item.diagnostics : undefined,
      risk_breakdown: item.riskBreakdown ?? undefined,
      ai_review: item.aiReview ?? undefined,
    });
  };

  const handleDeleteHistoryItem = async (id: string) => {
    try {
      const res = await deleteSnippet(id);
      if (!res?.ok) {
        setError('Could not delete this scan. Are you still signed in?');
        return;
      }
      setHistory((prev) => prev.filter((item) => item.id !== id));
      if (currentScanId === id) {
        setCurrentScanId(null);
        setCurrentScanPublic(false);
      }
    } catch (err) {
      console.error('Failed to delete snippet:', err);
      setError('Could not delete this scan.');
    }
  };

  const handleExecuteCode = async () => {
    if (!code.trim()) {
      setError('Paste or import some code in the editor first to run it.');
      return;
    }
    setError(null);
    setShowTerminal(true);
    setExecuting(true);
    setExecResult(null);
    try {
      const response = await postBackend('/execute', {
        code,
        language,
        stdin,
        ...(language === 'cpp' ? { cpp_std: cppStd } : {}),
      });
      if (!response.ok) {
        // 503 = sandbox isolation unavailable, 429 = rate limited / busy, 401 = bad API key.
        setExecResult({
          status: 'system_error',
          stdout: '',
          stderr: await backendError(response, 'Sandbox request failed'),
          exit_code: response.status,
          exec_time_ms: 0,
        });
        return;
      }
      setExecResult((await response.json()) as ExecutionResult);
    } catch {
      setExecResult({
        status: 'system_error',
        stdout: '',
        stderr: 'Could not reach the CodeBeacon API. Is it running?',
        exit_code: 1,
        exec_time_ms: 0,
      });
    } finally {
      setExecuting(false);
    }
  };

  const handleAnalyze = async () => {
    if (!code.trim()) {
      setError('Please enter or import some code in the editor before running diagnostics.');
      return;
    }
    const effectiveTitle = title.trim() || `Untitled ${LANGUAGE_NAMES[language]} Snippet`;
    if (!title.trim()) setTitle(effectiveTitle);

    setLoading(true);
    setError(null);
    setRefactorSummary(null);
    setResult(null);
    setForensics(null);

    try {
      const response = await postBackend('/analyze', { code, language });
      if (!response.ok) {
        setError(await backendError(response, 'Analysis failed'));
        return;
      }
      const metrics: ForensicsMetrics | undefined = (await response.json())?.data;
      if (!metrics || typeof metrics.bug_probability !== 'number') {
        throw new Error('Invalid diagnostic payload from backend.');
      }
      const riskScore = Math.round(metrics.bug_probability * 10) / 10;
      setResult(riskScore);
      setForensics(metrics);

      if (sessionUser) {
        const saved = await saveSnippetAnalysis({
          title: effectiveTitle,
          code,
          language,
          bugProbability: riskScore,
          maintainabilityIndex: metrics.maintainability_index,
          cyclomaticComplexity: metrics.cyclomatic_complexity,
          timeComplexity: metrics.time_complexity,
          spaceComplexity: metrics.space_complexity,
          warnings: metrics.warnings,
          functions: metrics.functions,
          diagnostics: metrics.diagnostics,
          riskBreakdown: metrics.risk_breakdown,
          aiReview: metrics.ai_review,
        });
        if (saved?.ok) {
          if (saved.id) setCurrentScanId(saved.id);
          setCurrentScanPublic(false);
          const updatedHistory = await getSnippetHistory();
          if (Array.isArray(updatedHistory)) setHistory(updatedHistory);
        }
      }
    } catch {
      setError('Analysis failed: could not reach the CodeBeacon API or read its response.');
    } finally {
      setLoading(false);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const { clientX, clientY } = e;
    if (parallaxFrame.current !== null) return;
    parallaxFrame.current = requestAnimationFrame(() => {
      parallaxFrame.current = null;
      const root = rootRef.current;
      if (!root) return;
      root.style.setProperty('--parallax-x', `${(clientX - window.innerWidth / 2) / 40}px`);
      root.style.setProperty('--parallax-y', `${(clientY - window.innerHeight / 2) / 40}px`);
    });
  };

  return (
    <div ref={rootRef} className="flex h-screen w-full bg-black text-gray-200 font-sans overflow-hidden relative" onMouseMove={handleMouseMove}>
      <ParallaxBackground />

      <HistorySidebar
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        history={history}
        onLoad={handleLoadHistoryItem}
        onDelete={handleDeleteHistoryItem}
      />

      <div className="relative z-10 flex-1 flex flex-col min-w-0 h-screen overflow-y-auto transition-all duration-300">
        <header className="flex items-center justify-between px-6 py-4 border-b border-gray-800/60 bg-black/40 backdrop-blur-md sticky top-0 z-30">
          <div className="flex items-center space-x-4">
            <button
              type="button"
              onClick={() => setIsSidebarOpen((prev) => !prev)}
              className="text-gray-400 hover:text-white transition-colors focus:outline-none p-1 -ml-1 cursor-pointer"
              aria-label="Toggle analysis history"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <div className="flex items-center space-x-2">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center shadow-[0_0_15px_rgba(59,130,246,0.5)]">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
              </div>
              <h1 className="text-xl font-extrabold tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-gray-100 to-gray-400 hidden sm:block">
                Code<span className="text-blue-500">Beacon</span>
              </h1>
            </div>
          </div>
          <div className="flex items-center space-x-5">
            <UserWidget />
          </div>
        </header>

        <main className="flex-1 flex flex-col items-center justify-center py-10 px-4 sm:px-6 lg:px-8 w-full max-w-5xl mx-auto">
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`w-full flex flex-col relative transition-all duration-300 ${isFullscreen ? 'z-[100]' : 'z-10'}`}
          >
            <div
              className={`absolute inset-0 bg-[#0d0d0d]/80 backdrop-blur-xl border rounded-2xl shadow-2xl pointer-events-none -z-10 transition-colors ${isDraggingFile ? 'border-blue-500 bg-blue-950/20' : 'border-gray-800/80'}`}
            ></div>

            <EditorToolbar
              language={language}
              onLanguageChange={setLanguage}
              cppStd={cppStd}
              onCppStdChange={setCppStd}
              sandboxStatus={sandboxStatus}
              onImportFile={processSelectedFile}
              showGenerate={showGenerate}
              onToggleGenerate={() => setShowGenerate((prev) => !prev)}
              showTerminal={showTerminal}
              onToggleTerminal={() => setShowTerminal((prev) => !prev)}
            />

            {showGenerate && (
              <AiGeneratePanel
                language={language}
                languageName={LANGUAGE_NAMES[language]}
                currentCode={code}
                onClose={() => setShowGenerate(false)}
                onGenerated={(generated) => {
                  setCode(generated);
                  resetReport();
                }}
              />
            )}

            <div className="p-6 relative flex flex-col flex-1">
              {isFullscreen && <div className="h-[400px] w-full pointer-events-none"></div>}

              <div
                className={`flex flex-col origin-center transition-all duration-700 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                  isFullscreen ? 'fixed inset-0 z-[9999] bg-black/95 backdrop-blur-md p-6 sm:p-10' : 'relative w-full z-20 bg-transparent'
                }`}
              >
                <div className="flex items-center justify-between mb-4 w-full">
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Snippet Title (or drag & drop a .cpp / .py / .java / .js / .rs file)..."
                    aria-label="Snippet title"
                    className="flex-1 bg-transparent text-xl font-bold text-white placeholder-gray-600 focus:outline-none border-b border-gray-800 focus:border-blue-500 pb-3 transition-colors mr-6"
                  />
                  <button
                    type="button"
                    onClick={() => setIsFullscreen(!isFullscreen)}
                    className="flex-shrink-0 p-2.5 bg-[#141414] hover:bg-[#1f1f1f] text-gray-400 hover:text-white rounded-lg border border-gray-800 transition-transform duration-300 hover:scale-105 focus:outline-none cursor-pointer"
                    title={isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
                  >
                    {isFullscreen ? (
                      <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="4 14 10 14 10 20" />
                        <polyline points="20 10 14 10 14 4" />
                        <line x1="14" y1="10" x2="21" y2="3" />
                        <line x1="3" y1="21" x2="10" y2="14" />
                      </svg>
                    ) : (
                      <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="15 3 21 3 21 9" />
                        <polyline points="9 21 3 21 3 15" />
                        <line x1="21" y1="3" x2="14" y2="10" />
                        <line x1="3" y1="21" x2="10" y2="14" />
                      </svg>
                    )}
                  </button>
                </div>

                <div
                  className={`relative w-full transition-all duration-700 ${
                    isFullscreen ? 'flex-1 rounded-xl overflow-hidden border border-gray-700/60 shadow-2xl' : 'h-[350px] rounded-lg overflow-hidden border border-gray-800/50'
                  }`}
                >
                  <CodeEditor
                    ref={editorHandle}
                    language={language}
                    code={code}
                    onChange={setCode}
                    diagnostics={forensics?.diagnostics}
                    prefs={editorPrefs}
                    vimStatusRef={vimStatusRef}
                  />
                </div>
              </div>

              {showTerminal && <IoTerminal stdin={stdin} onStdinChange={setStdin} executing={executing} execResult={execResult} />}
            </div>

            <div className="px-6 py-5 flex justify-between items-center bg-black/30 border-t border-gray-800/60 relative z-20 rounded-b-2xl">
              <div className="flex-1 flex items-center space-x-3">
                {!title.trim() && !error && (
                  <span className="text-xs text-gray-400 font-medium tracking-wide flex items-center">
                    Tip: Add a title above or import/drop a local code file
                  </span>
                )}
                {editorPrefs.vimMode && (
                  <div
                    ref={vimStatusRef}
                    className="cb-vim-status font-mono text-[11px] font-bold text-blue-400 tracking-wide ml-4 bg-blue-900/20 px-2 py-1 rounded min-w-[7rem]"
                    title="Vim mode (change in Settings)"
                  />
                )}
                {error && (
                  <p role="alert" className="text-red-400 text-sm font-medium">
                    {error}
                  </p>
                )}
              </div>

              <div className="flex items-center space-x-3">
                <button
                  type="button"
                  onClick={handleExecuteCode}
                  disabled={executing}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-semibold py-2.5 px-6 rounded-lg transition-all duration-300 disabled:opacity-50 cursor-pointer flex items-center space-x-2 border border-emerald-500/50"
                >
                  <span>{executing ? 'Running...' : 'Run Code'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleAnalyze}
                  disabled={loading}
                  className="bg-blue-600 hover:bg-blue-500 text-white font-semibold py-2.5 px-8 rounded-lg transition-all duration-300 shadow-[0_0_20px_rgba(37,99,235,0.2)] hover:shadow-[0_0_30px_rgba(37,99,235,0.4)] disabled:opacity-50 cursor-pointer flex items-center space-x-2 border border-blue-500/50"
                >
                  {loading ? (
                    <>
                      <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                      <span>Extracting AST...</span>
                    </>
                  ) : (
                    <span>Run Diagnostics</span>
                  )}
                </button>
              </div>
            </div>
          </div>

          {result !== null && (
            <ReportCard
              result={result}
              forensics={forensics}
              title={title}
              languageName={LANGUAGE_NAMES[language]}
              refactoring={refactoring}
              refactorSummary={refactorSummary}
              onRefactor={handleRefactorCode}
              onExport={handleExportReport}
              scanId={currentScanId}
              scanPublic={currentScanPublic}
              sharing={sharing}
              copiedShareLink={copiedShareLink}
              onShare={handleCopyShareLink}
              onMakePrivate={handleMakePrivate}
              onJumpToLine={(line) => editorHandle.current?.jumpToLine(line)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
