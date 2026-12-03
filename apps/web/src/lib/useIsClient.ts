'use client';

import { useSyncExternalStore } from 'react';

const noopSubscribe = () => () => {};

/** False during server rendering and hydration, true afterwards (for portals). */
export function useIsClient(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}
