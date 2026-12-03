'use client';

import { useSyncExternalStore } from 'react';

/**
 * Editor preferences persisted in localStorage.
 *
 * Read through useSyncExternalStore so the server render (defaults) and the
 * first client render agree, and every component sees updates immediately,
 * including changes made in other tabs.
 */
export interface EditorPrefs {
  vimMode: boolean;
  wordWrap: boolean;
  minimap: boolean;
  fontSize: number;
}

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  vimMode: false,
  wordWrap: false,
  minimap: false,
  fontSize: 14,
};

export const FONT_SIZES = [12, 13, 14, 15, 16, 18, 20];

const STORAGE_KEY = 'codebeacon:editor-prefs';
const listeners = new Set<() => void>();
let cached: { raw: string | null; value: EditorPrefs } | null = null;

function parse(raw: string | null): EditorPrefs {
  if (!raw) return DEFAULT_EDITOR_PREFS;
  try {
    const data = JSON.parse(raw) as Partial<EditorPrefs>;
    return {
      vimMode: typeof data.vimMode === 'boolean' ? data.vimMode : DEFAULT_EDITOR_PREFS.vimMode,
      wordWrap: typeof data.wordWrap === 'boolean' ? data.wordWrap : DEFAULT_EDITOR_PREFS.wordWrap,
      minimap: typeof data.minimap === 'boolean' ? data.minimap : DEFAULT_EDITOR_PREFS.minimap,
      fontSize: FONT_SIZES.includes(Number(data.fontSize)) ? Number(data.fontSize) : DEFAULT_EDITOR_PREFS.fontSize,
    };
  } catch {
    return DEFAULT_EDITOR_PREFS;
  }
}

// Used when localStorage is unavailable (e.g. disabled in some private modes):
// preferences then last for the current page view only.
let storageAvailable = true;
let memoryRaw: string | null = null;

function readRaw(): string | null {
  if (!storageAvailable) return memoryRaw;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    storageAvailable = false;
    return memoryRaw;
  }
}

function getSnapshot(): EditorPrefs {
  const raw = readRaw();
  // Return the same object while the stored value is unchanged (required by useSyncExternalStore).
  if (!cached || cached.raw !== raw) cached = { raw, value: parse(raw) };
  return cached.value;
}

function getServerSnapshot(): EditorPrefs {
  return DEFAULT_EDITOR_PREFS;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function saveEditorPrefs(update: Partial<EditorPrefs>) {
  const raw = JSON.stringify({ ...getSnapshot(), ...update });
  memoryRaw = raw;
  if (storageAvailable) {
    try {
      window.localStorage.setItem(STORAGE_KEY, raw);
    } catch {
      storageAvailable = false;
    }
  }
  listeners.forEach((listener) => listener());
}

export function useEditorPrefs(): EditorPrefs {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
