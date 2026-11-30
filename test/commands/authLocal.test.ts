import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import input from '@inquirer/input';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authLocalCommand } from '../../src/commands/authLocal';
import { isNonInteractive } from '../../src/envars';
import { getLocalAuthConfig } from '../../src/globalConfig/localAuth';
import logger from '../../src/logger';
import { localAuthService } from '../../src/server/services/localAuthService';
import { setConfigDirectoryPath } from '../../src/util/config/manage';
import { fetchWithProxy } from '../../src/util/fetch/index';
import { createMockResponse } from '../util/utils';

const CLI_TOKEN = 'a'.repeat(43);

vi.mock('@inquirer/input');
vi.mock('../../src/envars');
vi.mock('../../src/logger');
vi.mock('../../src/server/services/localAuthService', () => ({
  localAuthService: { resetPassword: vi.fn() },
}));
vi.mock('../../src/util/fetch/index');

describe('auth local command', () => {
  let program: Command;
  let tempConfigDirectory: string;

  beforeEach(() => {
    vi.resetAllMocks();
    process.exitCode = undefined;
    tempConfigDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'promptfoo-local-auth-command-'));
    setConfigDirectoryPath(tempConfigDirectory);
    vi.mocked(isNonInteractive).mockReturnValue(false);
    program = new Command('promptfoo');
    authLocalCommand(program.command('auth'));
  });

  afterEach(() => {
    setConfigDirectoryPath(undefined);
    fs.rmSync(tempConfigDirectory, { recursive: true, force: true });
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('prompts without echoing the password, validates the token, and stores no password', async () => {
    vi.mocked(input).mockResolvedValueOnce('owner').mockResolvedValueOnce('strong-password-value');
    vi.mocked(fetchWithProxy)
      .mockResolvedValueOnce(
        createMockResponse({
          ok: true,
          body: {
            success: true,
            username: 'owner',
            expiresAt: Date.now() + 1000,
            token: CLI_TOKEN,
          },
        }),
      )
      .mockResolvedValueOnce(
        createMockResponse({ ok: true, body: { valid: true, username: 'owner' } }),
      );

    await program.parseAsync(
      ['auth', 'local', 'login', '--host', 'https://promptfoo.example.com'],
      {
        from: 'user',
      },
    );

    const passwordPrompt = vi.mocked(input).mock.calls[1][0];
    expect(passwordPrompt.message).toMatch(/password/i);
    expect(passwordPrompt.transformer?.('secret', { isFinal: false })).toBe('******');
    expect(fetchWithProxy).toHaveBeenNthCalledWith(
      1,
      'https://promptfoo.example.com/api/auth/cli/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ username: 'owner', password: 'strong-password-value' }),
      }),
    );
    expect(fetchWithProxy).toHaveBeenNthCalledWith(
      2,
      'https://promptfoo.example.com/api/auth/cli/session',
      expect.objectContaining({ headers: { Authorization: `Bearer ${CLI_TOKEN}` } }),
    );
    expect(getLocalAuthConfig()).toMatchObject({
      host: 'https://promptfoo.example.com',
      required: true,
      token: CLI_TOKEN,
      username: 'owner',
    });
    expect(getLocalAuthConfig()).not.toHaveProperty('password');
  });

  it('refuses non-interactive login while retaining the required host marker', async () => {
    vi.mocked(isNonInteractive).mockReturnValue(true);

    await program.parseAsync(
      ['auth', 'local', 'login', '--host', 'https://promptfoo.example.com'],
      {
        from: 'user',
      },
    );

    expect(input).not.toHaveBeenCalled();
    expect(getLocalAuthConfig()).toEqual({ host: 'https://promptfoo.example.com', required: true });
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/interactive/i));
    expect(process.exitCode).toBe(1);
  });

  it('rejects remote HTTP before prompting or sending credentials', async () => {
    await program.parseAsync(['auth', 'local', 'login', '--host', 'http://promptfoo.example.com'], {
      from: 'user',
    });

    expect(input).not.toHaveBeenCalled();
    expect(fetchWithProxy).not.toHaveBeenCalled();
    expect(getLocalAuthConfig()).toBeUndefined();
    expect(process.exitCode).toBe(1);
  });

  it('does not save a token until the CLI session endpoint accepts it', async () => {
    vi.mocked(input).mockResolvedValueOnce('owner').mockResolvedValueOnce('strong-password-value');
    vi.mocked(fetchWithProxy)
      .mockResolvedValueOnce(
        createMockResponse({
          ok: true,
          body: {
            success: true,
            username: 'owner',
            expiresAt: Date.now() + 1000,
            token: CLI_TOKEN,
          },
        }),
      )
      .mockResolvedValueOnce(createMockResponse({ ok: true, body: { valid: false } }));

    await program.parseAsync(
      ['auth', 'local', 'login', '--host', 'https://promptfoo.example.com'],
      {
        from: 'user',
      },
    );

    expect(getLocalAuthConfig()).toEqual({ host: 'https://promptfoo.example.com', required: true });
    expect(process.exitCode).toBe(1);
  });

  it('keeps the configured host after logout and revokes the remote token', async () => {
    vi.mocked(input);
    const { setLocalAuthSession } = await import('../../src/globalConfig/localAuth');
    setLocalAuthSession('https://promptfoo.example.com', CLI_TOKEN, 'owner');
    vi.mocked(fetchWithProxy).mockResolvedValueOnce(
      createMockResponse({ ok: true, body: { success: true } }),
    );

    await program.parseAsync(['auth', 'local', 'logout'], { from: 'user' });

    expect(fetchWithProxy).toHaveBeenCalledWith(
      'https://promptfoo.example.com/api/auth/cli/logout',
      expect.objectContaining({ headers: { Authorization: `Bearer ${CLI_TOKEN}` } }),
    );
    expect(getLocalAuthConfig()).toEqual({ host: 'https://promptfoo.example.com', required: true });
  });

  it('reports the local owner after validating the stored token', async () => {
    const { setLocalAuthSession } = await import('../../src/globalConfig/localAuth');
    setLocalAuthSession('https://promptfoo.example.com', CLI_TOKEN, 'owner');
    vi.mocked(fetchWithProxy).mockResolvedValueOnce(
      createMockResponse({ ok: true, body: { valid: true, username: 'owner' } }),
    );

    await program.parseAsync(['auth', 'local', 'whoami'], { from: 'user' });

    expect(logger.info).toHaveBeenCalledWith('Signed in to the local Promptfoo instance as owner.');
  });

  it('resets the host-local owner password after masked confirmation', async () => {
    vi.mocked(input)
      .mockResolvedValueOnce('a new sufficiently strong password')
      .mockResolvedValueOnce('a new sufficiently strong password');

    await program.parseAsync(['auth', 'local', 'reset-password'], { from: 'user' });

    expect(localAuthService.resetPassword).toHaveBeenCalledWith(
      'a new sufficiently strong password',
    );
    expect(fetchWithProxy).not.toHaveBeenCalled();
  });
});
