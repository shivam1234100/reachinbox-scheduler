import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  // Read only API_PORT from the root .env, so the proxy follows the API's port.
  const rootDir = fileURLToPath(new URL('../..', import.meta.url));
  const { API_PORT } = loadEnv(mode, rootDir, ['API_PORT']);

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      // The Google OAuth origin is http://localhost:5173, so never fall back to another port.
      strictPort: true,
      proxy: {
        // The SPA only calls relative /api URLs. The session cookie rides along (cookies ignore ports).
        '/api': { target: `http://localhost:${API_PORT || 4000}` },
        // The "Queue dashboard" link opens Bull Board, which the API serves under /admin.
        '/admin': { target: `http://localhost:${API_PORT || 4000}` },
      },
    },
  };
});
