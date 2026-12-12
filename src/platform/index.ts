import { electronAdapter } from './electronAdapter';
import { indexedDbAdapter } from './indexedDbAdapter';
import type { PlatformAdapter } from './types';
import { webFallbackAdapter } from './webFallbackAdapter';

export type { PlatformAdapter } from './types';
export { electronAdapter } from './electronAdapter';
export { indexedDbAdapter } from './indexedDbAdapter';
export { webFallbackAdapter } from './webFallbackAdapter';

let customAdapter: PlatformAdapter | null = null;

function isElectronRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.electronAPI !== 'undefined' &&
    typeof window.electronAPI.getTimerState === 'function'
  );
}

function hasIndexedDbSupport(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export function getPlatformAdapter(): PlatformAdapter {
  if (customAdapter) return customAdapter;
  if (isElectronRuntime()) return electronAdapter;
  if (hasIndexedDbSupport()) return indexedDbAdapter;
  return webFallbackAdapter;
}

export function setPlatformAdapter(adapter: PlatformAdapter | null): void {
  customAdapter = adapter;
}
