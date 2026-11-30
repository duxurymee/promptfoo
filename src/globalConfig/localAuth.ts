import { isIP } from 'node:net';

import { readGlobalConfig, writeGlobalConfigPartial } from './globalConfig';

export interface LocalAuthConfig {
  host?: string;
  required?: boolean;
  token?: string;
  username?: string;
}

export type LocalAuthApiEndpoint = 'cli/login' | 'cli/session' | 'cli/logout';

function isLoopbackHostname(hostname: string): boolean {
  const unwrappedHostname = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    unwrappedHostname === 'localhost' ||
    unwrappedHostname === '::1' ||
    (isIP(unwrappedHostname) === 4 && unwrappedHostname.startsWith('127.'))
  );
}

export function normalizeLocalAuthHost(host: string): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(host);
  } catch {
    throw new Error('Enter a valid local Promptfoo instance URL');
  }

  if (
    !['http:', 'https:'].includes(parsedUrl.protocol) ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.search ||
    parsedUrl.hash ||
    !parsedUrl.hostname ||
    (parsedUrl.protocol === 'http:' && !isLoopbackHostname(parsedUrl.hostname))
  ) {
    throw new Error('Use HTTPS for remote instances; HTTP is allowed only on loopback');
  }

  const pathname = parsedUrl.pathname.replace(/\/+$/, '');
  return `${parsedUrl.origin}${pathname}`;
}

export function getLocalAuthApiUrl(host: string, endpoint: LocalAuthApiEndpoint): string {
  const normalizedHost = normalizeLocalAuthHost(host);
  const parsedUrl = new URL(normalizedHost);
  const basePath = parsedUrl.pathname.replace(/\/+$/, '');
  parsedUrl.pathname = `${basePath}/api/auth/${endpoint}`;
  return parsedUrl.toString();
}

export function getLocalAuthConfig(): LocalAuthConfig | undefined {
  const localAuth = readGlobalConfig().localAuth;
  return localAuth?.required ? { ...localAuth } : undefined;
}

export function setLocalAuthSession(host: string, token: string, username: string): void {
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(token)) {
    throw new Error('The local authentication server returned an invalid CLI token');
  }
  writeGlobalConfigPartial({
    localAuth: {
      host: normalizeLocalAuthHost(host),
      required: true,
      token,
      username: username.trim(),
    },
  });
}

export function setLocalAuthHost(host: string): void {
  writeGlobalConfigPartial({
    localAuth: {
      host: normalizeLocalAuthHost(host),
      required: true,
    },
  });
}

export function clearLocalAuthToken(): void {
  const localAuth = readGlobalConfig().localAuth;
  if (!localAuth) {
    return;
  }

  const updatedConfig = { ...localAuth, required: true };
  delete updatedConfig.token;
  delete updatedConfig.username;
  writeGlobalConfigPartial({ localAuth: updatedConfig });
}
