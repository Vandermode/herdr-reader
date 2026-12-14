import { existsSync } from 'node:fs';

// The installer puts the shared renderer inside the reader mod. In a source
// checkout the same helpers live at the repository root.
const installed = new URL('../reader/renderer/remote-cache.mjs', import.meta.url);
const source = new URL('../../renderer/remote-cache.mjs', import.meta.url);
export const { remoteCache } = await import(existsSync(installed) ? installed : source);
