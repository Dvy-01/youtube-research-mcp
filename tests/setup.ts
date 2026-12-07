import { afterEach, beforeEach, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
mkdirSync('.runtime', { recursive: true });
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request in an offline test'); })); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
