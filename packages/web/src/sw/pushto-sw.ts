// Drop-in PushTo service worker (source).
//
// Built to a single self-contained IIFE at dist/pushto-sw.js — the consumer
// copies that file verbatim to their web root. It cannot import page-side
// modules at runtime, so CORE_URL is inlined from PUSHTO_CORE_URL at build.
//
// W2-1 scaffold stub: install/activate/message/push/notificationclick/close
// handlers + IndexedDB storage land in W2-4. Kept minimal so the IIFE build
// produces a valid dist/pushto-sw.js from commit 1.
declare let self: ServiceWorkerGlobalScope;

const CORE_URL = process.env.PUSHTO_CORE_URL as string;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Referenced so the inlined constant survives tree-shaking in the stub build.
void CORE_URL;

// `export {}` marks this file as a module so `declare let self` is module-scoped
// (shadowing the ambient global `self: Window` from the DOM lib) instead of
// redeclaring it. W2-4 replaces this with real imports (sw-storage). The IIFE
// build erases the export — dist/pushto-sw.js stays self-contained.
export {};
