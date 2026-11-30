import input from '@inquirer/input';
import {
  LocalAuthCliLoginResponseSchema,
  LocalAuthCliSessionResponseSchema,
} from '../contracts/api/localAuth';
import { isNonInteractive } from '../envars';
import {
  clearLocalAuthToken,
  getLocalAuthApiUrl,
  getLocalAuthConfig,
  normalizeLocalAuthHost,
  setLocalAuthHost,
  setLocalAuthSession,
} from '../globalConfig/localAuth';
import logger from '../logger';
import { localAuthService } from '../server/services/localAuthService';
import { fetchWithProxy } from '../util/fetch/index';
import type { Command } from 'commander';

interface LoginOptions {
  host?: string;
}

function fail(message: string): void {
  logger.error(message);
  process.exitCode = 1;
}

function promptPassword(message: string, validation?: (value: string) => boolean | string) {
  return input({
    message,
    required: true,
    transformer: (value) => '*'.repeat(value.length),
    validate: validation,
  });
}

async function validateCliSession(host: string, token: string) {
  const response = await fetchWithProxy(getLocalAuthApiUrl(host, 'cli/session'), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error('Unable to verify the local CLI session');
  }
  const parsed = LocalAuthCliSessionResponseSchema.safeParse(await response.json());
  return parsed.success && parsed.data.valid ? parsed.data : null;
}

async function login(hostOption: string | undefined): Promise<void> {
  try {
    const savedHost = getLocalAuthConfig()?.host;
    const host = normalizeLocalAuthHost(hostOption || savedHost || '');
    setLocalAuthHost(host);
    if (isNonInteractive()) {
      fail('Local instance login requires an interactive terminal to enter the password.');
      return;
    }
    const username = (await input({ message: 'Local owner username', required: true })).trim();
    const password = await promptPassword('Local owner password');
    const response = await fetchWithProxy(getLocalAuthApiUrl(host, 'cli/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!response.ok) {
      throw new Error(
        response.status === 429
          ? 'Local login is temporarily locked. Try again later.'
          : 'Invalid local instance username or password.',
      );
    }

    const result = LocalAuthCliLoginResponseSchema.parse(await response.json());
    const session = await validateCliSession(host, result.token);
    if (!session) {
      throw new Error('The local authentication server could not validate the new CLI session.');
    }

    setLocalAuthSession(host, result.token, session.username || result.username);
    logger.info(
      `Signed in to the local Promptfoo instance as ${session.username || result.username}.`,
    );
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Local instance login failed.');
  }
}

async function logout(): Promise<void> {
  const localAuth = getLocalAuthConfig();
  if (!localAuth) {
    logger.info('No local Promptfoo instance is configured.');
    return;
  }

  try {
    if (localAuth.host && localAuth.token) {
      const response = await fetchWithProxy(getLocalAuthApiUrl(localAuth.host, 'cli/logout'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${localAuth.token}` },
      });
      if (!response.ok) {
        logger.warn(
          'The local instance did not confirm session revocation. The token was removed locally.',
        );
      }
    }
  } catch {
    logger.warn(
      'Could not reach the local instance to revoke the session. The token was removed locally.',
    );
  } finally {
    clearLocalAuthToken();
  }
  logger.info('Signed out of the local Promptfoo instance.');
}

async function whoami(): Promise<void> {
  const localAuth = getLocalAuthConfig();
  if (!localAuth) {
    logger.info('No local Promptfoo instance is configured.');
    return;
  }
  if (!localAuth.host || !localAuth.token) {
    logger.info('Not signed in to the local instance. Run `promptfoo auth local login`.');
    return;
  }

  try {
    const session = await validateCliSession(localAuth.host, localAuth.token);
    if (!session) {
      clearLocalAuthToken();
      logger.info('Not signed in to the local instance. Run `promptfoo auth local login`.');
      return;
    }
    logger.info(
      `Signed in to the local Promptfoo instance as ${session.username || localAuth.username}.`,
    );
  } catch {
    fail('Unable to verify the local CLI session. Check the instance connection and try again.');
  }
}

async function resetPassword(): Promise<void> {
  if (isNonInteractive()) {
    fail('Resetting the local owner password requires an interactive terminal.');
    return;
  }

  try {
    const password = await promptPassword(
      'New local owner password (at least 16 characters)',
      (value) => [...value].length >= 16 || 'Password must contain at least 16 characters',
    );
    const confirmation = await promptPassword('Confirm the new local owner password');
    if (password !== confirmation) {
      fail('The passwords do not match.');
      return;
    }
    await localAuthService.resetPassword(password);
    logger.info('Local owner password updated. All existing local sessions have been revoked.');
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Could not reset the local owner password.');
  }
}

export function authLocalCommand(authCommand: Command): void {
  const localCommand = authCommand
    .command('local')
    .description('Manage local instance authentication');

  localCommand
    .command('login')
    .description('Login to a self-hosted Promptfoo instance')
    .option('--host <url>', 'Self-hosted Promptfoo instance URL; HTTPS is required remotely')
    .action(async (options: LoginOptions) => login(options.host));

  localCommand
    .command('logout')
    .description('Logout from the configured local instance')
    .action(logout);

  localCommand
    .command('whoami')
    .description('Check the configured local instance session')
    .action(whoami);

  localCommand
    .command('reset-password')
    .description('Reset the local owner password on the host with database access')
    .action(resetPassword);
}
