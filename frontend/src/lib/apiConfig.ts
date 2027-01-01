/**
 * Single source of truth for the FastAPI backend base URL.
 * - Set VITE_API_BASE_URL in frontend/.env.local or Vercel Environment Variables.
 * - In local dev (Vite dev server), defaults to '/api' so one public address
 *   (LAN IP or Cloudflare tunnel) proxies /api/* to http://127.0.0.1:8000.
 * - Production builds keep explicit VITE_API_BASE_URL (or fallback http://localhost:8000).
 * Never put any secret API key in frontend environment variables.
 */
export function resolveApiBaseUrl(options?: {
  viteApiBaseUrl?: string | undefined;
  isDev?: boolean;
}): string {
  const configured = options?.viteApiBaseUrl?.trim().replace(/\/+$/, '');
  if (configured) {
    return configured;
  }
  return options?.isDev ? '/api' : 'http://localhost:8000';
}

export const API_BASE_URL: string = resolveApiBaseUrl({
  viteApiBaseUrl: import.meta.env.VITE_API_BASE_URL as string | undefined,
  isDev: Boolean(import.meta.env.DEV),
});

/**
 * Optional dedicated HIRES-SORT OCR microservice URL (e.g. Hugging Face Spaces,
 * Render, Railway, or Cloud Run). Set VITE_OCR_SERVICE_URL in Vercel / .env.local.
 * When unset, falls back to API_BASE_URL.
 */
export const OCR_SERVICE_URL: string = (
  (import.meta.env.VITE_OCR_SERVICE_URL as string | undefined)?.trim().replace(/\/+$/, '') || ''
);
