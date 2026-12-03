# CodeBeacon web app

The Next.js 16 (App Router) frontend of CodeBeacon: the Monaco-based IDE, Supabase
authentication, scan history and shared reports. See the [repository README](../../README.md)
for the full architecture and setup.

## Layout

| Path | Purpose |
| :--- | :--- |
| `src/app/page.tsx` | The IDE page (state and orchestration) |
| `components/` | UI pieces: toolbar, report card, I/O terminal, history sidebar, AI panel, auth and settings modals |
| `src/app/actions.ts` | Server Actions for saving, listing, sharing and deleting scans |
| `src/app/api/backend/[...path]/route.ts` | Server-side proxy to the FastAPI service (adds the API key, forwards the client IP) |
| `src/app/scan/[id]/page.tsx` | Shared report page (public reports, or the owner's private ones) |
| `src/proxy.ts` | Refreshes the Supabase session on each request |
| `src/lib/` | Shared types, editor preferences, local Monaco setup, server-side data access |

## Environment

Copy `.env.local.example` to `.env.local`. Next.js reads only this directory, so the
database URL, Supabase keys, `BACKEND_URL` and `CODEBEACON_API_KEY` must be set here.

## Scripts

Run from the repository root: `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm typecheck`,
or `pnpm test:e2e` for the browser smoke test.
