// Single place to configure the SecureDocs backend API URL
// Uses VITE_API_URL in production builds (GitHub Pages / Render / Vercel) and localhost in dev
export const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

// Shared JSON request helper for authenticated frontend API calls
export async function apiRequest(path, { token, method = 'GET', body, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { ok: res.ok, status: res.status, json };
}
