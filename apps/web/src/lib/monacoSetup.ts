'use client';

import { loader } from '@monaco-editor/react';

/**
 * Use the monaco-editor package bundled with the app instead of the copy
 * @monaco-editor/react downloads from the jsDelivr CDN by default. That
 * keeps the editor working without third-party network access, pins the
 * version to package.json, and gives monaco-vim the same Monaco instance
 * as the editor (it imports monaco-editor directly).
 */
let ready: Promise<void> | null = null;

export function ensureLocalMonaco(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const monaco = await import('monaco-editor');
      self.MonacoEnvironment = {
        getWorker(_workerId: string, label: string) {
          if (label === 'typescript' || label === 'javascript') {
            return new Worker(new URL('monaco-editor/esm/vs/language/typescript/ts.worker.js', import.meta.url));
          }
          return new Worker(new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url));
        },
      };
      loader.config({ monaco });
    })();
  }
  return ready;
}
