'use client';

import React, { useState, useEffect, useRef } from 'react';
import Editor, { type BeforeMount, type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import type { User } from '@supabase/supabase-js';
import UserWidget from '../../components/UserWidget';
import AiGeneratePanel from '../../components/AiGeneratePanel';
import { saveSnippetAnalysis, getSnippetHistory, deleteSnippet, setSnippetVisibility } from './actions';
import { createClient } from '../../utils/supabase/client';
import { useEditorPrefs } from '../lib/editorPrefs';
import { ensureLocalMonaco } from '../lib/monacoSetup';

type HistoryItem = Awaited<ReturnType<typeof getSnippetHistory>>[number];

const LANGUAGE_NAMES = {
  cpp: "C++",
  py: "Python",
  java: "Java",
  js: "JavaScript",
  rs: "Rust"
};

type LanguageKey = keyof typeof LANGUAGE_NAMES;

const CPP_STANDARD_LABELS: Record<string, string> = { 'c++17': 'C++17', 'c++20': 'C++20', 'c++23': 'C++23' };

/** The sandbox part of GET /health: what the server can really compile and run. */
interface SandboxStatus {
  isolated: boolean;
  unisolated_allowed: boolean;
  reason: string | null;
  toolchains: Partial<Record<LanguageKey, boolean>>;
  versions: Partial<Record<LanguageKey, string | null>>;
  cpp_standards: string[];
  default_cpp_standard: string;
}

const MONACO_LANGUAGES = {
  cpp: "cpp",
  py: "python",
  java: "java",
  js: "javascript",
  rs: "rust"
};

const EXTENSION_TO_LANGUAGE: Record<string, LanguageKey> = {
  '.cpp': 'cpp',
  '.py': 'py',
  '.java': 'java',
  '.js': 'js',
  '.rs': 'rs',
  '.rust': 'rs',
};

interface FunctionHotspot {
  name: string;
  cyclomatic_complexity: number;
  nloc: number;
  tokens: number;
  params: number;
  start_line: number;
  end_line: number;
}

interface DiagnosticItem {
  line: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

interface ForensicsMetrics {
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
  risk_breakdown?: {
    cyclomatic_complexity: number;
    nesting_depth: number;
    static_hazards: number;
    code_volume: number;
  };
  warnings?: string[];
  ai_review?: string;
  ai_review_engine?: string;
}

interface ExecutionResult {
  status: 'success' | 'compile_error' | 'runtime_error' | 'tle' | 'ole' | 'system_error';
  stdout: string;
  stderr: string;
  exit_code: number;
  exec_time_ms: number;
}

// All API calls go through the web app's server-side proxy, which adds the
// shared API key. There is deliberately no direct-to-127.0.0.1 fallback: in
// production that would target the visitor's own machine.
/** The API's `detail` message for a failed response (429 rate limit, 400, 503, ...). */
async function backendError(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null);
  return typeof body?.detail === 'string' ? body.detail : `${fallback} (HTTP ${response.status})`;
}

const REVIEW_LABELS: Record<string, string> = {
  'llama-3.3-70b': 'Llama 3.3 Diagnostic Review',
  'local-ast': 'AST Diagnostic Review (offline)',
};

async function postBackend(endpoint: string, payload: unknown) {
  return fetch(`/api/backend${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export default function CodeBeaconDebugger() {
  const [title, setTitle] = useState('');
  const [code, setCode] = useState('');
  const [language, setLanguage] = useState<LanguageKey>('cpp');
  const [cppStd, setCppStd] = useState('c++20');
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null);
  const [showGenerate, setShowGenerate] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [refactoring, setRefactoring] = useState(false);
  const [refactorSummary, setRefactorSummary] = useState<string | null>(null);
  const [currentScanId, setCurrentScanId] = useState<string | null>(null);
  const [currentScanPublic, setCurrentScanPublic] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [copiedShareLink, setCopiedShareLink] = useState(false);

  const [result, setResult] = useState<number | null>(null);
  const [forensics, setForensics] = useState<ForensicsMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const [showTerminal, setShowTerminal] = useState(false);
  const [stdin, setStdin] = useState('');
  const [execResult, setExecResult] = useState<ExecutionResult | null>(null);
  
  const [editorTheme, setEditorTheme] = useState('vs-dark');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  
  // Vim mode, word wrap, minimap and font size, persisted in localStorage.
  const editorPrefs = useEditorPrefs();
  const vimMode = editorPrefs.vimMode;
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const [editorInstance, setEditorInstance] = useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const [monacoReady, setMonacoReady] = useState(false);
  const vimStatusRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Parallax background: updated through CSS variables in an animation frame,
  // so moving the mouse no longer re-renders this whole component.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const parallaxFrame = useRef<number | null>(null);

  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [sessionUser, setSessionUser] = useState<User | null>(null);

  // Load the Monaco build bundled with the app (no CDN download).
  useEffect(() => {
    let cancelled = false;
    ensureLocalMonaco()
      .then(() => {
        if (!cancelled) setMonacoReady(true);
      })
      .catch((err) => console.error('Failed to load the code editor:', err));
    return () => {
      cancelled = true;
    };
  }, []);

  // Real Vim emulation (motions, operators, registers, :commands) via monaco-vim.
  useEffect(() => {
    if (!vimMode || !editorInstance || !vimStatusRef.current) return;
    let cancelled = false;
    let vim: { dispose: () => void } | null = null;
    const statusNode = vimStatusRef.current;
    import('monaco-vim')
      .then(({ initVimMode }) => {
        if (!cancelled) vim = initVimMode(editorInstance, statusNode);
      })
      .catch((err) => console.error('Failed to start Vim mode:', err));
    return () => {
      cancelled = true;
      vim?.dispose();
    };
  }, [vimMode, editorInstance]);

  useEffect(
    () => () => {
      if (parallaxFrame.current !== null) cancelAnimationFrame(parallaxFrame.current);
    },
    []
  );

  // Real compiler/runtime versions and sandbox state, instead of a hard-coded list.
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

  useEffect(() => {
    let isMounted = true;
    let subscription: { unsubscribe: () => void } | null = null;

    const initData = async () => {
      try {
        const supabase = createClient();
        const { data: { session } } = await supabase.auth.getSession();
        if (!isMounted) return;

        if (session?.user) {
          setSessionUser(session.user);
          getSnippetHistory()
            .then((dbHistory) => {
              if (isMounted && Array.isArray(dbHistory)) setHistory(dbHistory);
            })
            .catch((err) => console.warn('History fetch skipped:', err));
        }

        const { data: authListener } = supabase.auth.onAuthStateChange(async (_event, session) => {
          if (!isMounted) return;
          if (session?.user) {
            setSessionUser(session.user);
            getSnippetHistory()
              .then((dbHistory) => {
                if (isMounted && Array.isArray(dbHistory)) setHistory(dbHistory);
              })
              .catch(() => {});
          } else {
            setSessionUser(null);
            setHistory([]);
          }
        });

        subscription = authListener.subscription;
      } catch (err) {
        console.warn('Supabase init skipped:', err);
      }
    };

    initData();

    return () => {
      isMounted = false;
      if (subscription) subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (isFullscreen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => { document.body.style.overflow = ''; };
  }, [isFullscreen]);

  useEffect(() => {
    if (!editorRef.current || !monacoRef.current) return;

    const timer = setTimeout(() => {
      try {
        const editor = editorRef.current;
        const monaco = monacoRef.current;
        if (!editor || !monaco) return;

        const model = editor.getModel();
        if (!model || model.isDisposed()) {
          return;
        }

        if (!forensics?.diagnostics || forensics.diagnostics.length === 0) {
          monaco.editor.setModelMarkers(model, 'codebeacon', []);
          return;
        }

        const lineCount = Math.max(1, model.getLineCount());
        const markers = forensics.diagnostics.map((d) => {
          const safeLine = Math.min(Math.max(1, Number(d.line) || 1), lineCount);
          const maxCol = Math.max(1, model.getLineMaxColumn(safeLine));
          const severity =
            d.severity === 'error'
              ? monaco.MarkerSeverity.Error
              : d.severity === 'warning'
              ? monaco.MarkerSeverity.Warning
              : monaco.MarkerSeverity.Info;

          return {
            startLineNumber: safeLine,
            startColumn: 1,
            endLineNumber: safeLine,
            endColumn: maxCol,
            message: String(d.message || 'Diagnostic issue'),
            severity,
          };
        });

        monaco.editor.setModelMarkers(model, 'codebeacon', markers);
      } catch (markerErr) {
        console.warn('Skipped marker update during model transition:', markerErr);
      }
    }, 50);

    return () => clearTimeout(timer);
  }, [forensics, language, editorInstance]);

  const toolchainVersion = sandboxStatus?.versions?.[language] ?? null;
  const toolchainMissing = sandboxStatus ? sandboxStatus.toolchains?.[language] === false : false;
  const executionDisabled = sandboxStatus ? !sandboxStatus.isolated && !sandboxStatus.unisolated_allowed : false;
  const toolchainLabel =
    language === 'cpp'
      ? `${toolchainVersion ?? 'g++'} (${CPP_STANDARD_LABELS[cppStd] ?? cppStd})`
      : toolchainVersion ?? LANGUAGE_NAMES[language];

  const handleLanguageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setLanguage(e.target.value as LanguageKey);
  };

  const processSelectedFile = (file: File) => {
    const dotIndex = file.name.lastIndexOf('.');
    const ext = dotIndex !== -1 ? file.name.slice(dotIndex).toLowerCase() : '';

    if (!EXTENSION_TO_LANGUAGE[ext]) {
      setError(`Unsupported file "${file.name}". Only .cpp, .py, .java, .js, .rs, and .rust files are allowed.`);
      return;
    }

    const detectedLang = EXTENSION_TO_LANGUAGE[ext];
    const reader = new FileReader();

    reader.onload = (event) => {
      const content = event.target?.result;
      if (typeof content === 'string') {
        setForensics(null);
        setResult(null);
        setCurrentScanId(null);
        setRefactorSummary(null);
        setError(null);
        setLanguage(detectedLang);
        setTitle(file.name);
        setCode(content);
      }
    };

    reader.onerror = () => {
      setError(`Failed to read "${file.name}" from local storage.`);
    };

    reader.readAsText(file);
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processSelectedFile(file);
    e.target.value = '';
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
      const response = await postBackend('/refactor', {
        code,
        language,
        warnings: forensics?.warnings || [],
      });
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
      setError('Could not run automated refactoring. Check backend status.');
    } finally {
      setRefactoring(false);
    }
  };

  const handleJumpToLine = (line: number) => {
    if (!editorRef.current) return;
    try {
      editorRef.current.revealLineInCenter(line);
      editorRef.current.setPosition({ lineNumber: line, column: 1 });
      editorRef.current.focus();
    } catch {
      // Ignore if editor not ready
    }
  };

  const handleLoadHistoryItem = (item: HistoryItem) => {
    setForensics(null);
    setRefactorSummary(null);
    setCurrentScanId(item.id || null);
    setCurrentScanPublic(Boolean(item.isPublic));
    setTitle(item.title || 'Untitled Scan');
    setCode(item.code || '');
    if (item.language in LANGUAGE_NAMES) {
      setLanguage(item.language as LanguageKey);
    }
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

  const handleDeleteHistoryItem = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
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
        // 503 = sandbox isolation unavailable, 429 = all slots busy, 401 = bad API key.
        const body = await response.json().catch(() => null);
        setExecResult({
          status: 'system_error',
          stdout: '',
          stderr: typeof body?.detail === 'string' ? body.detail : `Sandbox request failed (HTTP ${response.status}).`,
          exit_code: response.status,
          exec_time_ms: 0,
        });
        return;
      }
      const data: ExecutionResult = await response.json();
      setExecResult(data);
    } catch {
      setExecResult({
        status: 'system_error',
        stdout: '',
        stderr: 'Failed to reach the execution sandbox on port 8000. Make sure uvicorn is running.',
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
    if (!title.trim()) {
      setTitle(effectiveTitle);
    }
    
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

      const responseData = await response.json();
      const metrics: ForensicsMetrics | undefined = responseData?.data;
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
      setError('Analysis failed. Ensure your FastAPI backend is running on port 8000.');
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

  const handleEditorWillMount: BeforeMount = (monaco) => {
    monacoRef.current = monaco;
    monaco.editor.defineTheme('vscode-dark-plus', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'keyword', foreground: '569cd6' },
        { token: 'identifier', foreground: '9cdcfe' },
        { token: 'type', foreground: '4ec9b0' },
        { token: 'class', foreground: '4ec9b0' },
        { token: 'interface', foreground: '4ec9b0' },
        { token: 'string', foreground: 'ce9178' },
        { token: 'number', foreground: 'b5cea8' },
        { token: 'comment', foreground: '6a9955' },
        { token: 'constant', foreground: '4fc1ff' },
        { token: 'operator', foreground: 'd4d4d4' },
        { token: 'delimiter', foreground: 'd4d4d4' },
      ],
      colors: {
        'editor.background': '#0a0a0a',
        'editor.foreground': '#d4d4d4',
        'editorLineNumber.foreground': '#858585',
        'editorCursor.foreground': '#c6c6c6',
        'editor.selectionBackground': '#264f78',
        'editor.lineHighlightBackground': '#1c1f24',
      },
    });
  };

  const handleEditorDidMount: OnMount = (editor, monaco) => {
    setEditorTheme('vscode-dark-plus');
    editorRef.current = editor;
    monacoRef.current = monaco;
    setEditorInstance(editor);
  };

  return (
    <div
      ref={rootRef}
      className="flex h-screen w-full bg-black text-gray-200 font-sans overflow-hidden relative"
      onMouseMove={handleMouseMove}
    >
      <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden">
        <div 
          className="absolute inset-[-50px] bg-[radial-gradient(rgba(59,130,246,0.8)_1px,transparent_1px)] [background-size:20px_20px] blur-[2px] opacity-30 transition-transform duration-75 ease-out pointer-events-none"
          style={{ transform: 'translate(calc(var(--parallax-x, 0px) * 0.5), calc(var(--parallax-y, 0px) * 0.5))' }}
        ></div>
        <div 
          className="absolute inset-[-50px] bg-[radial-gradient(#4a4a4a_1px,transparent_1px)] [background-size:20px_20px] opacity-70 transition-transform duration-75 ease-out pointer-events-none"
          style={{ transform: 'translate(var(--parallax-x, 0px), var(--parallax-y, 0px))' }}
        ></div>
        <div className="absolute top-[-10%] left-1/2 -translate-x-1/2 w-[800px] h-[400px] bg-blue-600/15 blur-[120px] rounded-full pointer-events-none"></div>
      </div>

      <div 
        className={`relative z-20 flex flex-col bg-[#0a0a0a]/90 backdrop-blur-xl transition-all duration-300 ease-in-out overflow-hidden whitespace-nowrap flex-shrink-0 ${
          isSidebarOpen ? 'w-72 opacity-100 border-r border-gray-800/60 pointer-events-auto' : 'w-0 opacity-0 border-none pointer-events-none'
        }`}
      >
        <div className="w-72 flex flex-col h-full">
          <div className="flex items-center justify-between p-5 border-b border-gray-800/60">
            <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wider">Analysis History</h2>
            <button 
              type="button"
              onClick={() => setIsSidebarOpen(false)}
              className="text-gray-500 hover:text-white transition-colors cursor-pointer"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          
          <div className="flex-1 overflow-y-auto p-4 flex flex-col">
            {history.length === 0 ? (
              <div className="text-gray-500 space-y-3 p-4 text-center mt-10">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-10 w-10 mx-auto opacity-20" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 002-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                </svg>
                <p className="text-sm">No recent scans.<br/>Your history will appear here.</p>
              </div>
            ) : (
              <div className="w-full flex flex-col space-y-3">
                {history.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => handleLoadHistoryItem(item)}
                    className="p-4 bg-[#111] border border-gray-800/60 rounded-xl hover:bg-[#1a1a1a] hover:border-blue-500/40 cursor-pointer transition-all text-left flex flex-col group relative"
                  >
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold text-gray-200 truncate group-hover:text-blue-400 transition-colors pr-6">{item.title}</h4>
                      <button
                        type="button"
                        onClick={(e) => handleDeleteHistoryItem(e, item.id)}
                        className="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-red-400 transition-opacity p-1 cursor-pointer"
                        title="Delete snippet"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                    <div className="flex justify-between items-center mt-3">
                      <span className="text-[10px] uppercase font-bold text-gray-500 bg-gray-800/50 px-2 py-1 rounded">{item.language}</span>
                      <span className={`text-[11px] font-bold ${item.bugProbability > 50 ? 'text-red-400' : item.bugProbability > 20 ? 'text-yellow-400' : 'text-green-400'}`}>
                        {item.bugProbability}% Risk
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="relative z-10 flex-1 flex flex-col min-w-0 h-screen overflow-y-auto transition-all duration-300">
        
        <header className="flex items-center justify-between px-6 py-4 border-b border-gray-800/60 bg-black/40 backdrop-blur-md sticky top-0 z-30">
          <div className="flex items-center space-x-4">
            <button 
              type="button"
              onClick={() => setIsSidebarOpen((prev) => !prev)}
              className="text-gray-400 hover:text-white transition-colors focus:outline-none p-1 -ml-1 cursor-pointer"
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
            <div className={`absolute inset-0 bg-[#0d0d0d]/80 backdrop-blur-xl border rounded-2xl shadow-2xl pointer-events-none -z-10 transition-colors ${isDraggingFile ? 'border-blue-500 bg-blue-950/20' : 'border-gray-800/80'}`}></div>

            <div className="flex flex-wrap items-center justify-between gap-3 bg-black/50 px-6 py-4 border-b border-gray-800/60 rounded-t-2xl">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <select
                    value={language}
                    onChange={handleLanguageChange}
                    className="appearance-none bg-[#1a1a1a] border border-gray-700 text-gray-200 text-sm font-medium rounded-md pl-4 pr-10 py-2 focus:outline-none focus:border-blue-500 transition-colors cursor-pointer"
                  >
                    {Object.entries(LANGUAGE_NAMES).map(([key, name]) => (
                      <option key={key} value={key}>{name}</option>
                    ))}
                  </select>
                  <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-gray-400">
                    <svg className="fill-current h-4 w-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="M9.293 12.95l.707.707L15.657 8l-1.414-1.414L10 10.828 5.757 6.586 4.343 8z"/></svg>
                  </div>
                </div>

                {language === 'cpp' ? (
                  <div className="relative" title="C++ language standard passed to g++ (-std=...)">
                    <select
                      value={cppStd}
                      onChange={(e) => setCppStd(e.target.value)}
                      className="appearance-none bg-[#1a1a1a] border border-gray-700 text-gray-400 text-sm font-medium rounded-md pl-4 pr-10 py-2 focus:outline-none focus:border-blue-500 transition-colors cursor-pointer"
                    >
                      {(sandboxStatus?.cpp_standards ?? ['c++17', 'c++20', 'c++23']).map((std) => (
                        <option key={std} value={std}>
                          {CPP_STANDARD_LABELS[std] ?? std}
                          {toolchainVersion ? ` · ${toolchainVersion}` : ''}
                        </option>
                      ))}
                    </select>
                    <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-gray-500">
                      <svg className="fill-current h-4 w-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="M9.293 12.95l.707.707L15.657 8l-1.414-1.414L10 10.828 5.757 6.586 4.343 8z"/></svg>
                    </div>
                  </div>
                ) : (
                  <span
                    className={`text-sm font-medium rounded-md px-4 py-2 border ${toolchainMissing ? 'text-red-300 border-red-900/60 bg-red-950/20' : 'text-gray-400 border-gray-700 bg-[#1a1a1a]'}`}
                    title="Runtime installed on the CodeBeacon server"
                  >
                    {toolchainMissing ? `${LANGUAGE_NAMES[language]}: not installed on server` : toolchainVersion ?? LANGUAGE_NAMES[language]}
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
                  onChange={handleFileImport}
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
                  onClick={() => setShowGenerate((prev) => !prev)}
                  className={`text-xs font-semibold px-3.5 py-2 rounded-md border transition-colors cursor-pointer ${showGenerate ? 'text-white bg-purple-700/60 border-purple-500/70' : 'text-purple-300 hover:text-white bg-purple-950/40 hover:bg-purple-900/50 border-purple-700/50'}`}
                  title="Generate code from a description (Groq Llama 3.3)"
                >
                  ✨ AI Generate
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowTerminal((prev) => !prev)}
                className="text-xs font-semibold text-gray-300 hover:text-white bg-[#161616] hover:bg-[#222] border border-gray-700 px-3.5 py-2 rounded-lg transition-colors cursor-pointer"
              >
                {showTerminal ? "Hide I/O Terminal" : "Open I/O Terminal"}
              </button>
            </div>

            {showGenerate && (
              <AiGeneratePanel
                language={language}
                languageName={LANGUAGE_NAMES[language]}
                currentCode={code}
                onClose={() => setShowGenerate(false)}
                onGenerated={(generated) => {
                  setCode(generated);
                  setForensics(null);
                  setResult(null);
                  setCurrentScanId(null);
                  setCurrentScanPublic(false);
                  setRefactorSummary(null);
                  setError(null);
                }}
              />
            )}

            <div className="p-6 relative flex flex-col flex-1">
              
              {isFullscreen && <div className="h-[400px] w-full pointer-events-none"></div>}

              <div 
                className={`flex flex-col origin-center transition-all duration-700 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                  isFullscreen 
                    ? 'fixed inset-0 z-[9999] bg-black/95 backdrop-blur-md p-6 sm:p-10' 
                    : 'relative w-full z-20 bg-transparent'
                }`}
              >
                <div className="flex items-center justify-between mb-4 w-full">
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Snippet Title (or drag & drop a .cpp / .py / .java / .js / .rs file)..."
                    className="flex-1 bg-transparent text-xl font-bold text-white placeholder-gray-600 focus:outline-none border-b border-gray-800 focus:border-blue-500 pb-3 transition-colors mr-6"
                  />
                  
                  <button 
                    type="button"
                    onClick={() => setIsFullscreen(!isFullscreen)}
                    className="flex-shrink-0 p-2.5 bg-[#141414] hover:bg-[#1f1f1f] text-gray-400 hover:text-white rounded-lg border border-gray-800 transition-transform duration-300 hover:scale-105 focus:outline-none cursor-pointer"
                    title={isFullscreen ? "Exit Full Screen" : "Enter Full Screen"}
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

                <div className={`relative w-full transition-all duration-700 ${
                  isFullscreen ? 'flex-1 rounded-xl overflow-hidden border border-gray-700/60 shadow-2xl' : 'h-[350px] rounded-lg overflow-hidden border border-gray-800/50'
                }`}>
                  {monacoReady ? (
                  <Editor
                    height="100%"
                    language={MONACO_LANGUAGES[language]}
                    theme={editorTheme} 
                    value={code}
                    onChange={(value: string | undefined) => setCode(value || '')}
                    beforeMount={handleEditorWillMount}
                    onMount={handleEditorDidMount}
                    options={{
                      minimap: { enabled: editorPrefs.minimap },
                      wordWrap: editorPrefs.wordWrap ? 'on' : 'off',
                      fontSize: editorPrefs.fontSize,
                      fontFamily: "'Fira Code', 'JetBrains Mono', 'Consolas', monospace",
                      fontLigatures: true,
                      padding: { top: 20 },
                      scrollBeyondLastLine: false,
                      smoothScrolling: true,
                      cursorBlinking: "smooth",
                      cursorSmoothCaretAnimation: "on",
                      formatOnPaste: true,
                      automaticLayout: true,
                    }}
                    loading={
                      <div className="flex items-center justify-center h-full text-gray-500 text-sm">
                        Initializing Editor...
                      </div>
                    }
                  />
                  ) : (
                    <div className="flex items-center justify-center h-full text-gray-500 text-sm">
                      Initializing Editor...
                    </div>
                  )}
                </div>
              </div>

              {showTerminal && (
                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4 bg-black/60 border border-gray-800/80 rounded-xl p-4 relative z-20">
                  <div className="flex flex-col">
                    <label className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-2">Custom Input (stdin)</label>
                    <textarea
                      value={stdin}
                      onChange={(e) => setStdin(e.target.value)}
                      placeholder="Paste competitive programming test case input here..."
                      className="w-full h-28 bg-[#0a0a0a] border border-gray-800 rounded-lg p-3 text-xs font-mono text-gray-200 focus:outline-none focus:border-blue-500 resize-none"
                    />
                  </div>
                  <div className="flex flex-col">
                    <div className="flex items-center justify-between mb-2">
                      <label className="text-xs font-bold uppercase tracking-wider text-gray-400">Sandbox Output (stdout / stderr)</label>
                      {execResult && (
                        <span className={`text-[11px] font-mono px-2 py-0.5 rounded ${execResult.status === 'success' ? 'bg-green-900/30 text-green-400' : 'bg-red-900/30 text-red-400'}`}>
                          {execResult.status.toUpperCase()} • {execResult.exec_time_ms} ms
                        </span>
                      )}
                    </div>
                    <pre className="w-full h-28 bg-[#0a0a0a] border border-gray-800 rounded-lg p-3 text-xs font-mono overflow-y-auto whitespace-pre-wrap text-gray-300">
                      {executing
                        ? "Compiling & running in isolated sandbox..."
                        : execResult
                        ? `${execResult.stdout}${execResult.stderr ? `\n${execResult.stderr}` : ''}` || "(No output)"
                        : "Click 'Run Code' to execute against stdin."}
                    </pre>
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-5 flex justify-between items-center bg-black/30 border-t border-gray-800/60 relative z-20 rounded-b-2xl">
              <div className="flex-1 flex items-center space-x-3">
                {!title.trim() && !error && (
                  <span className="text-xs text-gray-400 font-medium tracking-wide flex items-center">
                    Tip: Add a title above or import/drop a local code file
                  </span>
                )}
                
                {vimMode && (
                  <div
                    ref={vimStatusRef}
                    className="cb-vim-status font-mono text-[11px] font-bold text-blue-400 tracking-wide ml-4 bg-blue-900/20 px-2 py-1 rounded min-w-[7rem]"
                    title="Vim mode (change in Settings)"
                  />
                )}
                
                {error && <p className="text-red-400 text-sm font-medium">{error}</p>}
              </div>
              
              <div className="flex items-center space-x-3">
                <button
                  type="button"
                  onClick={handleExecuteCode}
                  disabled={executing}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-semibold py-2.5 px-6 rounded-lg transition-all duration-300 disabled:opacity-50 cursor-pointer flex items-center space-x-2 border border-emerald-500/50"
                >
                  <span>{executing ? "Running..." : "Run Code"}</span>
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
            <div className="mt-8 w-full border border-gray-800/80 bg-[#0d0d0d]/90 rounded-2xl p-6 transition-all duration-500 backdrop-blur-md relative z-20 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800/80 pb-4">
                <div>
                  <h2 className="text-sm font-bold uppercase tracking-wider text-gray-200">Forensics Report Card</h2>
                  <p className="text-xs text-gray-500 mt-0.5">{title || 'Untitled Snippet'} • {LANGUAGE_NAMES[language]}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRefactorCode}
                    disabled={refactoring}
                    className="text-xs font-semibold text-emerald-300 hover:text-white bg-emerald-950/40 hover:bg-emerald-900/50 border border-emerald-700/50 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {refactoring ? 'Refactoring...' : '✨ Auto-Fix Hazards'}
                  </button>

                  {currentScanId && (
                    <button
                      type="button"
                      onClick={handleCopyShareLink}
                      disabled={sharing}
                      title={currentScanPublic ? 'Copy the public link to this report' : 'Make this report public and copy its link'}
                      className="text-xs font-semibold text-purple-300 hover:text-white bg-purple-950/40 hover:bg-purple-900/50 border border-purple-700/50 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {copiedShareLink ? '✓ Public Link Copied!' : currentScanPublic ? 'Copy Public Link' : 'Share Report Link'}
                    </button>
                  )}
                  {currentScanId && currentScanPublic && (
                    <button
                      type="button"
                      onClick={handleMakePrivate}
                      disabled={sharing}
                      title="Turn off the public link"
                      className="text-xs font-semibold text-gray-300 hover:text-white bg-gray-900/60 hover:bg-gray-800 border border-gray-700/60 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Make Private
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleExportReport}
                    className="text-xs font-semibold text-blue-400 hover:text-blue-300 bg-blue-950/30 hover:bg-blue-950/50 border border-blue-800/50 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer"
                  >
                    Export JSON Report
                  </button>
                </div>
              </div>

              {refactorSummary && (
                <div className="bg-emerald-950/25 border border-emerald-800/50 text-emerald-300 text-xs px-4 py-3 rounded-xl flex items-center justify-between">
                  <span><strong>Auto-Fix Applied:</strong> {refactorSummary}</span>
                  <span className="text-[11px] text-gray-400">Click &ldquo;Run Diagnostics&rdquo; to re-score</span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className={`p-5 rounded-xl border text-center ${result > 50 ? 'border-red-900/50 bg-red-900/10' : result > 20 ? 'border-yellow-900/50 bg-yellow-900/10' : 'border-green-900/50 bg-green-900/10'}`}>
                  <h3 className="text-gray-400 text-[11px] font-bold uppercase tracking-widest mb-1">Bug Probability</h3>
                  <span className={`text-4xl font-black tracking-tight ${result > 50 ? 'text-red-500' : result > 20 ? 'text-yellow-500' : 'text-green-500'}`}>
                    {result}%
                  </span>
                </div>

                <div className="p-5 rounded-xl border border-gray-800/80 bg-black/40 text-center">
                  <h3 className="text-gray-400 text-[11px] font-bold uppercase tracking-widest mb-1">Maintainability</h3>
                  <span className="text-4xl font-black tracking-tight text-blue-400">
                    {forensics?.maintainability_index !== undefined ? `${forensics.maintainability_index}` : 'N/A'}
                  </span>
                  {forensics?.loc !== undefined && (
                    <p className="text-xs text-gray-500 mt-1">{forensics.loc} NLOC • {forensics.token_count ?? 0} Tokens</p>
                  )}
                </div>

                <div className="p-5 rounded-xl border border-gray-800/80 bg-black/40 text-center">
                  <h3 className="text-gray-400 text-[11px] font-bold uppercase tracking-widest mb-1">Cyclomatic Complexity</h3>
                  <span className="text-4xl font-black tracking-tight text-purple-400">
                    {forensics?.cyclomatic_complexity ?? 'N/A'}
                  </span>
                  {forensics?.max_nesting_depth !== undefined && (
                    <p className="text-xs text-gray-500 mt-1">Nesting Depth: {forensics.max_nesting_depth}</p>
                  )}
                </div>

                <div className="p-5 rounded-xl border border-gray-800/80 bg-black/40 text-center">
                  <h3 className="text-gray-400 text-[11px] font-bold uppercase tracking-widest mb-1">Estimated Big-O</h3>
                  <span className="text-2xl font-black tracking-tight text-emerald-400 block mt-1">
                    {forensics?.time_complexity ?? 'O(N)'}
                  </span>
                  <p className="text-xs text-gray-500 mt-1">Space: {forensics?.space_complexity ?? 'O(1)'}</p>
                </div>
              </div>

              {forensics?.risk_breakdown && (
                <div className="border-t border-gray-800/80 pt-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">ML Risk Attribution Breakdown</h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-black/40 border border-gray-800/60 rounded-lg p-3">
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-gray-400">Branching (CCN)</span>
                        <span className="text-purple-400 font-bold">{forensics.risk_breakdown.cyclomatic_complexity}%</span>
                      </div>
                      <div className="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden">
                        <div className="bg-purple-500 h-full" style={{ width: `${forensics.risk_breakdown.cyclomatic_complexity}%` }}></div>
                      </div>
                    </div>
                    <div className="bg-black/40 border border-gray-800/60 rounded-lg p-3">
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-gray-400">Nesting Depth</span>
                        <span className="text-yellow-400 font-bold">{forensics.risk_breakdown.nesting_depth}%</span>
                      </div>
                      <div className="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden">
                        <div className="bg-yellow-500 h-full" style={{ width: `${forensics.risk_breakdown.nesting_depth}%` }}></div>
                      </div>
                    </div>
                    <div className="bg-black/40 border border-gray-800/60 rounded-lg p-3">
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-gray-400">Static Hazards</span>
                        <span className="text-red-400 font-bold">{forensics.risk_breakdown.static_hazards}%</span>
                      </div>
                      <div className="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden">
                        <div className="bg-red-500 h-full" style={{ width: `${forensics.risk_breakdown.static_hazards}%` }}></div>
                      </div>
                    </div>
                    <div className="bg-black/40 border border-gray-800/60 rounded-lg p-3">
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-gray-400">Code Volume</span>
                        <span className="text-blue-400 font-bold">{forensics.risk_breakdown.code_volume}%</span>
                      </div>
                      <div className="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden">
                        <div className="bg-blue-500 h-full" style={{ width: `${forensics.risk_breakdown.code_volume}%` }}></div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {forensics?.functions && forensics.functions.length > 0 && (
                <div className="border-t border-gray-800/80 pt-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">Function-Level AST Hotspots (Click to Jump)</h4>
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
                          <tr
                            key={i}
                            onClick={() => handleJumpToLine(fn.start_line)}
                            className="hover:bg-blue-950/20 cursor-pointer transition-colors"
                          >
                            <td className="py-2.5 px-3 font-mono font-semibold text-blue-400">{fn.name}</td>
                            <td className="py-2.5 px-3 font-mono text-gray-400">L{fn.start_line}–L{fn.end_line}</td>
                            <td className="py-2.5 px-3">
                              <span className={`px-2 py-0.5 rounded font-bold ${fn.cyclomatic_complexity > 10 ? 'bg-red-900/30 text-red-400' : 'bg-green-900/30 text-green-400'}`}>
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
                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">Static & AST Forensics</h4>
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
          )}

        </main>
      </div>
    </div>
  );
}