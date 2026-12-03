'use client';

import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import Editor, { type BeforeMount, type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import type { EditorPrefs } from '../src/lib/editorPrefs';
import { ensureLocalMonaco } from '../src/lib/monacoSetup';
import { MONACO_LANGUAGES, type DiagnosticItem, type LanguageKey } from '../src/lib/forensics';

export interface CodeEditorHandle {
  /** Scroll to a 1-based line, put the cursor there and focus the editor. */
  jumpToLine: (line: number) => void;
}

interface CodeEditorProps {
  ref?: React.Ref<CodeEditorHandle>;
  language: LanguageKey;
  code: string;
  onChange: (code: string) => void;
  /** Backend diagnostics, shown as inline squiggles. */
  diagnostics?: DiagnosticItem[];
  prefs: EditorPrefs;
  /** Element where monaco-vim renders its mode and ":" command line. */
  vimStatusRef: React.RefObject<HTMLDivElement | null>;
}

const THEME = 'vscode-dark-plus';

const defineTheme: BeforeMount = (monaco) => {
  monaco.editor.defineTheme(THEME, {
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

const placeholder = (
  <div className="flex items-center justify-center h-full text-gray-500 text-sm">Initializing Editor...</div>
);

/** Monaco editor (bundled locally) with diagnostics markers and optional Vim mode. */
export default function CodeEditor({ ref, language, code, onChange, diagnostics, prefs, vimStatusRef }: CodeEditorProps) {
  const [monacoReady, setMonacoReady] = useState(false);
  const [editor, setEditor] = useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      jumpToLine(line: number) {
        if (!editor) return;
        editor.revealLineInCenter(line);
        editor.setPosition({ lineNumber: line, column: 1 });
        editor.focus();
      },
    }),
    [editor]
  );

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
    const statusNode = vimStatusRef.current;
    if (!prefs.vimMode || !editor || !statusNode) return;
    let cancelled = false;
    let vim: { dispose: () => void } | null = null;
    import('monaco-vim')
      .then(({ initVimMode }) => {
        if (!cancelled) vim = initVimMode(editor, statusNode);
      })
      .catch((err) => console.error('Failed to start Vim mode:', err));
    return () => {
      cancelled = true;
      vim?.dispose();
    };
  }, [prefs.vimMode, editor, vimStatusRef]);

  // Backend diagnostics -> inline squiggles.
  useEffect(() => {
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!monaco || !model || model.isDisposed()) return;
    const lineCount = Math.max(1, model.getLineCount());
    const markers = (diagnostics ?? []).map((d) => {
      const line = Math.min(Math.max(1, Number(d.line) || 1), lineCount);
      return {
        startLineNumber: line,
        startColumn: 1,
        endLineNumber: line,
        endColumn: Math.max(1, model.getLineMaxColumn(line)),
        message: String(d.message || 'Diagnostic issue'),
        severity:
          d.severity === 'error'
            ? monaco.MarkerSeverity.Error
            : d.severity === 'warning'
              ? monaco.MarkerSeverity.Warning
              : monaco.MarkerSeverity.Info,
      };
    });
    monaco.editor.setModelMarkers(model, 'codebeacon', markers);
  }, [diagnostics, editor, language]);

  const handleBeforeMount: BeforeMount = (monaco) => {
    monacoRef.current = monaco;
    defineTheme(monaco);
  };

  const handleMount: OnMount = (instance, monaco) => {
    monacoRef.current = monaco;
    setEditor(instance);
  };

  if (!monacoReady) return placeholder;

  return (
    <Editor
      height="100%"
      language={MONACO_LANGUAGES[language]}
      theme={THEME}
      value={code}
      onChange={(value) => onChange(value ?? '')}
      beforeMount={handleBeforeMount}
      onMount={handleMount}
      options={{
        minimap: { enabled: prefs.minimap },
        wordWrap: prefs.wordWrap ? 'on' : 'off',
        fontSize: prefs.fontSize,
        fontFamily: "'Fira Code', 'JetBrains Mono', 'Consolas', monospace",
        fontLigatures: true,
        padding: { top: 20 },
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        cursorSmoothCaretAnimation: 'on',
        formatOnPaste: true,
        automaticLayout: true,
      }}
      loading={placeholder}
    />
  );
}
