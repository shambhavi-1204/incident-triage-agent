# Incident Triage Agent -- Chat UI

Plain HTML/CSS/vanilla JS, no framework, no build step. Connects to a running
Worker's `/chat?subject=<subject>` WebSocket route and lets you chat with
that subject's `IncidentDO`.

## Running locally

**Open `index.html` directly in a browser.** This is the simplest path and
is what actually works cleanly in this repo: `wrangler pages dev pages` (or
`wrangler pages dev .` run from inside `pages/`) walks up the directory tree
and picks up the repo's root `wrangler.toml` -- which declares Durable
Object / Workflow bindings for the main Worker -- and fails with "Your
Worker depends on the following Durable Objects, which are not exported in
your entrypoint file" because the Pages shim entrypoint doesn't export them.
Since this site has no build step and no server-side code, there's nothing
`wrangler pages dev` buys over just opening the file.

1. Start the Worker: `npx wrangler dev` (from the repo root).
2. Open `pages/index.html` directly in your browser (double-click it, or
   `open pages/index.html` on macOS).
3. Edit `WORKER_ORIGIN` at the top of `app.js` if your Worker isn't at
   `ws://localhost:8787`, or before deploying this site against a deployed
   Worker (use `wss://` for a deployed Worker).
4. Enter a subject (e.g. `acme/widgets`), click connect, then ask a question.

## Deploying

**Do not run any `wrangler` deploy command from the repo root.** It picks up
the root `wrangler.toml` (which declares this project's Durable Object/
Workflow bindings) and can deploy a second full Worker using that config,
silently reassigning the shared `eval-workflow` Workflow class away from the
real app and breaking its correlation until you redeploy the real Worker to
reclaim it. This happened once during development.

This site is deployed as a Worker-with-static-assets (Cloudflare's current
unified model), not a classic Pages project, even though it lives under
`pages/` -- `wrangler pages deploy` targets the old Pages product and will
fail with "project does not exist" against it. Deploy it like this instead:

1. Copy `index.html`, `app.js`, and `style.css` into a separate, empty
   directory with no `wrangler.toml`/`wrangler.jsonc` anywhere in its parent
   chain.
2. In that directory, add a minimal `wrangler.jsonc`:
   ```jsonc
   {
     "name": "infra-incident-evidence-agent-chat",
     "compatibility_date": "2026-12-08",
     "assets": { "directory": "." }
   }
   ```
3. Add a `.assetsignore` in the same directory listing `wrangler.jsonc`,
   `.assetsignore`, and `.wrangler` -- otherwise wrangler uploads its own
   config/build files as public static assets alongside the real site.
4. Update `WORKER_ORIGIN` in `app.js` to the deployed Worker's `wss://`
   origin, then run `npx wrangler deploy` from that directory.
