import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearLocalAuthToken,
  getLocalAuthConfig,
  normalizeLocalAuthHost,
  setLocalAuthSession,
} from '../../src/globalConfig/localAuth';
import { setConfigDirectoryPath } from '../../src/util/config/manage';

const CLI_TOKEN = 'a'.repeat(43);

describe('local auth global config', () => {
  let tempDir: string;
  let configPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptfoo-local-auth-'));
    configPath = path.join(tempDir, 'promptfoo.yaml');
    setConfigDirectoryPath(tempDir);
  });

  afterEach(() => {
    setConfigDirectoryPath(undefined);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    ['https://promptfoo.example.com', 'https://promptfoo.example.com'],
    ['https://promptfoo.example.com/promptfoo/', 'https://promptfoo.example.com/promptfoo'],
    ['http://localhost:3000/', 'http://localhost:3000'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
  ])('normalizes a secure local-auth host %s', (host, normalized) => {
    expect(normalizeLocalAuthHost(host)).toBe(normalized);
  });

  it.each([
    'http://promptfoo.example.com',
    'ftp://localhost:3000',
    'https://user:password@promptfoo.example.com',
    'https://promptfoo.example.com?token=secret',
    'https://promptfoo.example.com#fragment',
  ])('rejects an unsafe local-auth host %s', (host) => {
    expect(() => normalizeLocalAuthHost(host)).toThrow();
  });

  it('stores only the host, CLI token, and username with owner-only file permissions', () => {
    setLocalAuthSession('https://promptfoo.example.com', CLI_TOKEN, 'owner');

    expect(getLocalAuthConfig()).toEqual({
      host: 'https://promptfoo.example.com',
      required: true,
      token: CLI_TOKEN,
      username: 'owner',
    });
    const configText = fs.readFileSync(configPath, 'utf8');
    expect(configText).not.toContain('password');
    if (process.platform !== 'win32') {
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
      fs.chmodSync(configPath, 0o644);
      expect(getLocalAuthConfig()?.token).toBe(CLI_TOKEN);
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    }
  });

  it('keeps the host and required marker when logout removes the token', () => {
    setLocalAuthSession('https://promptfoo.example.com', CLI_TOKEN, 'owner');

    clearLocalAuthToken();

    expect(getLocalAuthConfig()).toEqual({
      host: 'https://promptfoo.example.com',
      required: true,
    });
  });
});
