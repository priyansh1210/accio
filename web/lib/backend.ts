/** Where the Python backend is. Vercel sets BACKEND_URL when the app runs (see vercel.json). */
export const BACKEND = (process.env.BACKEND_URL ?? 'http://127.0.0.1:8000').replace(/\/$/, '')
