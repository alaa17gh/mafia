// The game server lives on the same site under /api (Cloudflare Worker).
// VITE_API_BASE lets a local dev server point somewhere else.
export const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '')
