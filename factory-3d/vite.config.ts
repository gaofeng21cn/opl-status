import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_URL =
  process.env.OPL_STATE_SNAPSHOT_URL ??
  'http://127.0.0.1:18950/v1/dashboard-snapshot?window_min=60';
const TOKEN_FILE =
  process.env.OPL_STATE_TOKEN_FILE ??
  path.join(os.homedir(), '.config/opl/matrix-state-api.token');

function readBearerToken(): string {
  const fromEnv = process.env.OPL_STATE_BEARER_TOKEN?.trim() || process.env.OPL_STATE_API_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: string | object) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function localDevSnapshotProxyPlugin(): Plugin {
  const handler = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => {
    const reqPath = (req.url ?? '').split('?')[0];
    if (reqPath !== '/api/live-snapshot') {
      next();
      return;
    }

    const token = readBearerToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const upstream = await fetch(SNAPSHOT_URL, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!upstream.ok) {
        sendJson(res, 503, { ok: false, fallback: true, status: upstream.status });
        return;
      }
      sendJson(res, 200, await upstream.text());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'fetch_failed';
      sendJson(res, 503, { ok: false, fallback: true, error: message });
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    name: 'opl-3d-local-dev-proxy',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        void handler(req, res, next);
      });
    },
  };
}

export default defineConfig({
  root: __dirname,
  base: '/autocast/3d/',
  publicDir: path.resolve(__dirname, 'public'),
  resolve: {
    alias: {
      '@factory-sdk': path.resolve(__dirname, '../factory-sdk'),
    },
  },
  plugins: [react(), localDevSnapshotProxyPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5179,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(__dirname, '../dist/public-assets/autocast/3d'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          r3f: ['@react-three/fiber', '@react-three/drei'],
        },
      },
    },
  },
});
