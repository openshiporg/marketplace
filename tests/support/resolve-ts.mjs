// Test-only module resolution: lets `node --test` load app files the way Next.js does,
// i.e. extensionless relative imports ('./utils'), the '@/' alias for the repo root, JSON without
// an import attribute, and package subpaths without an exports map ('next/headers').
import { registerHooks } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve as resolvePath } from 'node:path';

const root = resolvePath(dirname(fileURLToPath(import.meta.url)), '../..');
const CANDIDATES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

function findFile(base) {
  for (const suffix of CANDIDATES) {
    const file = base + suffix;
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    let base = null;
    // Only ES module imports from this repo's own files need help; leave require() and node_modules alone.
    const fromRepo = context.parentURL?.startsWith('file:') && !context.parentURL.includes('/node_modules/');
    if (!fromRepo || !context.conditions?.includes('import')) return nextResolve(specifier, context);
    if (specifier.startsWith('@/')) base = join(root, specifier.slice(2));
    else if (specifier.startsWith('./') || specifier.startsWith('../')) {
      base = resolvePath(dirname(fileURLToPath(context.parentURL)), specifier);
    }
    if (base) {
      const file = findFile(base);
      if (file) {
        // Next.js imports JSON without `with { type: 'json' }`; Node requires it.
        const ctx = file.endsWith('.json') ? { ...context, importAttributes: { ...context.importAttributes, type: 'json' } } : context;
        const out = nextResolve(pathToFileURL(file).href, ctx);
        return file.endsWith('.json') ? { ...out, importAttributes: { ...out.importAttributes, type: 'json' } } : out;
      }
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      // Package subpaths without an exports map, e.g. 'next/headers' -> 'next/headers.js'.
      if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:') && specifier.includes('/')) {
        return nextResolve(specifier + '.js', context);
      }
      throw error;
    }
  },
});
