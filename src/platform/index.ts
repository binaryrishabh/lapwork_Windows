import { electronAdapter } from './electronAdapter';
import type { PlatformAdapter } from './types';
import { webFallbackAdapter } from './webFallbackAdapter';

export type { PlatformAdapter } from './types';
export { electronAdapter } from './electronAdapter';
export { webFallbackAdapter } from './webFallbackAdapter';

let customAdapter: PlatformAdapter | null = null;

function isElectronRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.electronAPI !== 'undefined' &&
    typeof window.electronAPI.getTimerState === 'function'
  );
}

export function getPlatformAdapter(): PlatformAdapter {
  if (customAdapter) return customAdapter;
  return isElectronRuntime() ? electronAdapter : webFallbackAdapter;
}

export function setPlatformAdapter(adapter: PlatformAdapter | null): void {
  customAdapter = adapter;
}
