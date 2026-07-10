import { defineConfig } from 'tsup';
import { config } from 'dotenv';

config();

const PUSHTO_CORE_URL = process.env.PUSHTO_CORE_URL;

if (!PUSHTO_CORE_URL) {
  throw new Error('PUSHTO_CORE_URL is not set');
}

export default defineConfig([
  // Entry 1: the page SDK — a tree-shakeable ESM+CJS library with type defs.
  {
    entry: { index: 'src/index.ts' },
    format: ['esm', 'cjs'],
    dts: {
      resolve: true,
      compilerOptions: {
        composite: false,
        incremental: false,
      },
    },
    // Cleaning is done once by the build script (rm -rf dist) BEFORE tsup runs.
    // Do NOT clean here: the two configs build concurrently, so a per-config
    // clean can race and wipe the other entry's already-written output.
    clean: false,
    env: {
      PUSHTO_CORE_URL,
    },
    sourcemap: true,
    target: 'es2020',
    outDir: 'dist',
    treeshake: true,
    outExtension({ format }) {
      return {
        js: format === 'esm' ? '.js' : '.cjs',
      };
    },
  },
  // Entry 2: the drop-in service worker — a single self-contained IIFE the
  // consumer copies verbatim to their web root. CORE_URL is inlined at build;
  // no runtime imports, no type defs. Emits dist/pushto-sw.js.
  {
    entry: { 'pushto-sw': 'src/sw/pushto-sw.ts' },
    format: ['iife'],
    dts: false,
    clean: false,
    env: {
      PUSHTO_CORE_URL,
    },
    sourcemap: true,
    target: 'es2020',
    outDir: 'dist',
    treeshake: true,
    outExtension() {
      return {
        js: '.js',
      };
    },
  },
]);
