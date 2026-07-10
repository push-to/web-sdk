# web-demo — local harness for the Wave 2 e2e smoke

A minimal static page (`index.html`) with **Subscribe** / **Identify** buttons that drive the
built `@push-to/web` SDK against a real core. **Owner of the smoke run + evidence: the
test-engineer** — this is just the scaffold. Add `STEPS.md` (mirroring the extension's
`q5-smoke-extension/STEPS.md`) with the click/close assertions and screenshots.

> Gated on **Wave 0 being live** (correlation token on broadcasts) for the click/close tracking
> assertions — see PLAN §6.2 (A1).

## Run it

1. Build the SDK against the core you're testing (Wave 0 must be deployed there):

   ```sh
   cd ../../                       # repo root
   PUSHTO_CORE_URL="https://api.pushto.ai" bun run build
   ```

2. Copy the two built artifacts into this directory (both are gitignored here):

   ```sh
   cp packages/web/dist/index.js      tools/web-demo/sdk.js
   cp packages/web/dist/pushto-sw.js  tools/web-demo/pushto-sw.js
   ```

3. Serve **this directory** at a server root (so `pushto-sw.js` is at `/pushto-sw.js` → scope `/`;
   no `Service-Worker-Allowed` header needed when the SW is at the root):

   ```sh
   cd tools/web-demo && python3 -m http.server 8080
   # open http://localhost:8080
   ```

4. Enter a **publishable** API key, click **Subscribe** (this is the required user gesture), then
   **Identify**. Watch the on-page log and the browser console.

> Never paste a real key into a committed file. The key is typed into the page at runtime only.
