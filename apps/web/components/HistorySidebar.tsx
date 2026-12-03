'use client';

import { riskTone, type HistoryItem } from '../src/lib/forensics';

interface HistorySidebarProps {
  isOpen: boolean;
  onClose: () => void;
  history: HistoryItem[];
  onLoad: (item: HistoryItem) => void;
  onDelete: (id: string) => void;
}

/** Saved scans of the signed-in user (newest first). */
export default function HistorySidebar({ isOpen, onClose, history, onLoad, onDelete }: HistorySidebarProps) {
  return (
    <div
      className={`relative z-20 flex flex-col bg-[#0a0a0a]/90 backdrop-blur-xl transition-all duration-300 ease-in-out overflow-hidden whitespace-nowrap flex-shrink-0 ${
        isOpen ? 'w-72 opacity-100 border-r border-gray-800/60 pointer-events-auto' : 'w-0 opacity-0 border-none pointer-events-none'
      }`}
      aria-hidden={!isOpen}
    >
      <div className="w-72 flex flex-col h-full">
        <div className="flex items-center justify-between p-5 border-b border-gray-800/60">
          <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wider">Analysis History</h2>
          <button type="button" onClick={onClose} className="text-gray-500 hover:text-white transition-colors cursor-pointer" aria-label="Close history">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 flex flex-col">
          {history.length === 0 ? (
            <div className="text-gray-500 space-y-3 p-4 text-center mt-10">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-10 w-10 mx-auto opacity-20" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1}
                  d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 002-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"
                />
              </svg>
              <p className="text-sm">
                No recent scans.
                <br />
                Sign in and run diagnostics to build your history.
              </p>
            </div>
          ) : (
            <div className="w-full flex flex-col space-y-3">
              {history.map((item) => (
                <div
                  key={item.id}
                  onClick={() => onLoad(item)}
                  className="p-4 bg-[#111] border border-gray-800/60 rounded-xl hover:bg-[#1a1a1a] hover:border-blue-500/40 cursor-pointer transition-all text-left flex flex-col group relative"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-gray-200 truncate group-hover:text-blue-400 transition-colors pr-6">{item.title}</h4>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(item.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-red-400 transition-opacity p-1 cursor-pointer"
                      title="Delete snippet"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                        />
                      </svg>
                    </button>
                  </div>
                  <div className="flex justify-between items-center mt-3 gap-2">
                    <span className="flex items-center gap-1.5">
                      <span className="text-[10px] uppercase font-bold text-gray-500 bg-gray-800/50 px-2 py-1 rounded">{item.language}</span>
                      {item.isPublic && (
                        <span className="text-[10px] uppercase font-bold text-purple-300 bg-purple-900/30 px-2 py-1 rounded" title="Shared publicly">
                          Public
                        </span>
                      )}
                    </span>
                    <span className={`text-[11px] font-bold ${riskTone(item.bugProbability).soft}`}>{item.bugProbability}% Risk</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
