// Single place to configure the SecureDocs backend API URL
// Uses VITE_API_URL in production builds (GitHub Pages / Render / Vercel) and localhost in dev
export const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
