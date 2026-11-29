export interface HeadsUpRuntimeConfig {
  backendUrl?: string;
  accessToken?: string;
}

const DEFAULT_BACKEND_URL = 'http://127.0.0.1:3000';

let runtimeAccessToken: string | null = null;

function getRuntimeConfig(): HeadsUpRuntimeConfig {
  if (typeof window !== 'undefined' && window.__HEADS_UP_CONFIG__) {
    return window.__HEADS_UP_CONFIG__;
  }
  return {};
}

function normalizeUrl(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : null;
}

export function getBackendUrl(): string {
  const runtimeUrl = normalizeUrl(getRuntimeConfig().backendUrl);
  if (runtimeUrl) return runtimeUrl;

  const buildUrl = normalizeUrl(import.meta.env?.VITE_BACKEND_URL);
  return buildUrl || DEFAULT_BACKEND_URL;
}

export function getAccessToken(): string | null {
  const runtimeToken = getRuntimeConfig().accessToken;
  if (typeof runtimeToken === 'string' && runtimeToken.trim().length > 0) {
    return runtimeToken.trim();
  }
  return runtimeAccessToken;
}

export function configureHeadsUp(config: HeadsUpRuntimeConfig): void {
  if (typeof config.accessToken === 'string') {
    runtimeAccessToken = config.accessToken.trim() || null;
  }

  if (typeof window !== 'undefined') {
    window.__HEADS_UP_CONFIG__ = { ...(window.__HEADS_UP_CONFIG__ || {}), ...config };
  }
}

export function isBackendConfigured(): boolean {
  return getAccessToken() !== null;
}

export class BackendConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackendConfigurationError';
  }
}

export async function backendFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getAccessToken();
  if (!token) {
    throw new BackendConfigurationError('Backend access token not configured');
  }

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body !== undefined && init.body !== null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const baseUrl = getBackendUrl();
  const url = path.startsWith('/') ? `${baseUrl}${path}` : `${baseUrl}/${path}`;
  return fetch(url, { ...init, headers });
}

declare global {
  interface Window {
    __HEADS_UP_CONFIG__?: HeadsUpRuntimeConfig;
    configureHeadsUp?: (config: HeadsUpRuntimeConfig) => void;
  }
}

if (typeof window !== 'undefined') {
  window.configureHeadsUp = configureHeadsUp;
}
