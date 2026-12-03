'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { User } from '@supabase/supabase-js';
import { createClient } from '../utils/supabase/client';
import { FONT_SIZES, saveEditorPrefs, useEditorPrefs } from '../src/lib/editorPrefs';
import { useIsClient } from '../src/lib/useIsClient';

interface ProfileSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  initialTab: 'profile' | 'settings';
}

function metadataString(user: User | null, key: string): string {
  const value = user?.user_metadata?.[key];
  return typeof value === 'string' ? value : '';
}

const HANDLE_RE = /^[A-Za-z0-9_.-]{0,40}$/;

/**
 * Profile + editor settings. The parent remounts it (via `key`) each time it
 * opens, so the form always starts from the saved values.
 */
export default function ProfileSettingsModal({ isOpen, onClose, user, initialTab }: ProfileSettingsModalProps) {
  const isClient = useIsClient();
  const prefs = useEditorPrefs();
  const [activeTab, setActiveTab] = useState<'profile' | 'settings'>(initialTab);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // `display_name` is ours: GitHub/Google rewrite `full_name` on every sign-in.
  const initialName =
    metadataString(user, 'display_name') || metadataString(user, 'full_name') || metadataString(user, 'user_name');
  const [displayName, setDisplayName] = useState(initialName);
  const [codeforces, setCodeforces] = useState(metadataString(user, 'codeforces_handle'));
  const [leetcode, setLeetcode] = useState(metadataString(user, 'leetcode_handle'));

  // Draft editor settings, applied on save.
  const [draft, setDraft] = useState(prefs);

  if (!isOpen || !isClient) return null;

  const profileChanged =
    displayName.trim() !== initialName ||
    codeforces.trim() !== metadataString(user, 'codeforces_handle') ||
    leetcode.trim() !== metadataString(user, 'leetcode_handle');

  const handleSave = async () => {
    setError(null);
    if (!HANDLE_RE.test(codeforces.trim()) || !HANDLE_RE.test(leetcode.trim())) {
      setError('Handles may only contain letters, digits, "_", "." and "-" (max 40 characters).');
      setActiveTab('profile');
      return;
    }
    setIsSaving(true);
    try {
      if (user && profileChanged) {
        // Stored in the Supabase user's metadata; onAuthStateChange updates the header.
        const { error: updateError } = await createClient().auth.updateUser({
          data: {
            display_name: displayName.trim().slice(0, 80),
            codeforces_handle: codeforces.trim(),
            leetcode_handle: leetcode.trim(),
          },
        });
        if (updateError) {
          setError(updateError.message);
          setActiveTab('profile');
          return;
        }
      }
      saveEditorPrefs(draft);
      onClose();
    } catch {
      setError('Could not save your changes. Check your connection and try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const avatarUrl = metadataString(user, 'avatar_url') || metadataString(user, 'picture');
  const userName = displayName.trim() || 'Developer';

  const toggle = (key: 'vimMode' | 'wordWrap' | 'minimap', label: string, description: string) => (
    <div className="flex items-center justify-between p-4 bg-[#141414] border border-gray-800 rounded-xl">
      <div>
        <h4 className="text-sm font-medium text-gray-200">{label}</h4>
        <p className="text-xs text-gray-500 mt-0.5">{description}</p>
      </div>
      <label className="relative inline-flex items-center cursor-pointer">
        <input
          type="checkbox"
          checked={draft[key]}
          onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.checked }))}
          className="sr-only peer"
          aria-label={label}
        />
        <div className="w-9 h-5 bg-gray-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-gray-300 after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
      </label>
    </div>
  );

  const inputClass =
    'w-full bg-[#141414] border border-gray-800 rounded-lg px-3 py-2 text-gray-200 text-sm focus:outline-none focus:border-blue-500 transition-colors';

  const modalContent = (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200" onClick={onClose}></div>

      <div className="w-full max-w-2xl h-[520px] flex bg-[#0a0a0a] border border-gray-800 rounded-2xl shadow-[0_0_50px_rgba(0,0,0,0.8)] overflow-hidden relative z-10 animate-in zoom-in-95 duration-200">
        <div className="w-48 bg-[#141414] border-r border-gray-800 p-4 flex flex-col space-y-2">
          <h3 className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-4 px-2">Account</h3>
          <button
            onClick={() => setActiveTab('profile')}
            className={`flex items-center space-x-3 px-3 py-2.5 rounded-lg text-sm transition-colors ${activeTab === 'profile' ? 'bg-blue-600/20 text-blue-400 font-medium' : 'text-gray-400 hover:bg-[#1f1f1f] hover:text-gray-200'}`}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
            <span>Public Profile</span>
          </button>
          <button
            onClick={() => setActiveTab('settings')}
            className={`flex items-center space-x-3 px-3 py-2.5 rounded-lg text-sm transition-colors ${activeTab === 'settings' ? 'bg-blue-600/20 text-blue-400 font-medium' : 'text-gray-400 hover:bg-[#1f1f1f] hover:text-gray-200'}`}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
            <span>Editor Settings</span>
          </button>
        </div>

        <div className="flex-1 flex flex-col relative overflow-hidden">
          <button onClick={onClose} className="absolute top-4 right-4 text-gray-500 hover:text-white transition-colors z-20" aria-label="Close">
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>

          <div className="flex-1 overflow-y-auto p-8">
            {activeTab === 'profile' ? (
              <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-300">
                <h2 className="text-2xl font-bold text-white mb-2">Public Profile</h2>

                <div className="flex items-center space-x-6 pb-6 border-b border-gray-800">
                  <div className="w-20 h-20 rounded-full bg-gray-800 border-2 border-gray-700 overflow-hidden flex items-center justify-center">
                    {avatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element -- remote provider avatars, no next/image domain config
                      <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    ) : (
                      <span className="text-3xl text-gray-500">{userName.charAt(0).toUpperCase()}</span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 max-w-[16rem]">
                    Your avatar comes from the account you signed in with (for example GitHub or Google). Change it there and sign in again to update it.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-gray-400 mb-1" htmlFor="cb-display-name">Display Name</label>
                    <input id="cb-display-name" type="text" value={displayName} maxLength={80} onChange={(e) => setDisplayName(e.target.value)} className={inputClass} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400 mb-1" htmlFor="cb-email">Email Address</label>
                    <input id="cb-email" type="text" disabled value={user?.email ?? ''} className="w-full bg-[#0d0d0d] border border-gray-800/50 rounded-lg px-3 py-2 text-gray-500 text-sm cursor-not-allowed" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400 mb-1" htmlFor="cb-codeforces">Codeforces Handle</label>
                    <input id="cb-codeforces" type="text" value={codeforces} maxLength={40} onChange={(e) => setCodeforces(e.target.value)} placeholder="e.g. tourist" className={inputClass} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-400 mb-1" htmlFor="cb-leetcode">LeetCode Handle</label>
                    <input id="cb-leetcode" type="text" value={leetcode} maxLength={40} onChange={(e) => setLeetcode(e.target.value)} placeholder="e.g. neetcode" className={inputClass} />
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4 animate-in fade-in slide-in-from-right-4 duration-300">
                <h2 className="text-2xl font-bold text-white mb-6">Editor Settings</h2>
                {toggle('vimMode', 'Vim Keybindings', 'Full Vim emulation (motions, operators, :commands) in the editor')}
                {toggle('wordWrap', 'Word Wrap', 'Wrap long lines instead of scrolling horizontally')}
                {toggle('minimap', 'Minimap', 'Show the code overview on the right edge of the editor')}
                <div className="flex items-center justify-between p-4 bg-[#141414] border border-gray-800 rounded-xl">
                  <div>
                    <h4 className="text-sm font-medium text-gray-200">Font Size</h4>
                    <p className="text-xs text-gray-500 mt-0.5">Editor text size in pixels</p>
                  </div>
                  <select
                    value={draft.fontSize}
                    onChange={(e) => setDraft((prev) => ({ ...prev, fontSize: Number(e.target.value) }))}
                    className="bg-[#1a1a1a] border border-gray-700 text-gray-200 text-sm rounded-md px-3 py-1.5 focus:outline-none focus:border-blue-500"
                    aria-label="Font size"
                  >
                    {FONT_SIZES.map((size) => (
                      <option key={size} value={size}>{size}px</option>
                    ))}
                  </select>
                </div>
                <p className="text-[11px] text-gray-600">Editor settings are stored in this browser.</p>
              </div>
            )}
          </div>

          <div className="p-4 border-t border-gray-800 bg-[#0a0a0a] flex items-center justify-between gap-4">
            <p className="text-xs text-red-300 min-h-[1rem]">{error}</p>
            <button
              onClick={handleSave}
              disabled={isSaving}
              className="bg-white hover:bg-gray-200 text-black font-semibold py-2 px-6 rounded-lg transition-colors text-sm flex items-center disabled:opacity-60"
            >
              {isSaving ? (
                <>
                  <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-black" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                  Saving...
                </>
              ) : 'Save Changes'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
