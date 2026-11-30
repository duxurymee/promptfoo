import {
  clearLocalAuthToken,
  getLocalAuthApiUrl,
  getLocalAuthConfig,
} from '../globalConfig/localAuth';
import { fetchWithProxy } from '../util/fetch/index';
import type { Command } from 'commander';

const LOCAL_AUTH_RECOVERY_ACTIONS = new Set(['login', 'logout', 'whoami', 'reset-password']);

export class LocalAuthGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalAuthGateError';
  }
}

function getCommandPath(command: Command): string[] {
  const parts: string[] = [];
  let current: Command | null = command;
  while (current) {
    const name = current.name();
    if (name && name !== 'promptfoo') {
      parts.unshift(name);
    }
    current = current.parent;
  }
  return parts;
}

function isLocalAuthRecoveryCommand(command: Command): boolean {
  const path = getCommandPath(command);
  if (path.at(-1) === 'help' || path.at(-1) === 'version') {
    return true;
  }
  return (
    path.length === 3 &&
    path[0] === 'auth' &&
    path[1] === 'local' &&
    LOCAL_AUTH_RECOVERY_ACTIONS.has(path[2])
  );
}

export async function enforceLocalAuthForCommand(actionCommand: Command): Promise<void> {
  const localAuth = getLocalAuthConfig();
  if (!localAuth?.required || isLocalAuthRecoveryCommand(actionCommand)) {
    return;
  }

  if (!localAuth.host || !localAuth.token) {
    throw new LocalAuthGateError(
      'This CLI requires local authentication. Run `promptfoo auth local login --host <url>` first.',
    );
  }

  let response: Response;
  try {
    response = await fetchWithProxy(getLocalAuthApiUrl(localAuth.host, 'cli/session'), {
      headers: { Authorization: `Bearer ${localAuth.token}` },
    });
  } catch {
    throw new LocalAuthGateError(
      'Unable to verify the local CLI session. Check the instance connection and try again.',
    );
  }

  let session: { valid?: boolean };
  try {
    session = response.ok ? await response.json() : {};
  } catch {
    session = {};
  }

  if (!response.ok || session.valid !== true) {
    if (response.ok && session.valid === false) {
      clearLocalAuthToken();
    }
    throw new LocalAuthGateError(
      'The local CLI session is invalid or expired. Run `promptfoo auth local login` to sign in again.',
    );
  }
}

export function registerLocalAuthGate(program: Command): void {
  program.hook('preAction', async (_thisCommand, actionCommand) => {
    await enforceLocalAuthForCommand(actionCommand);
  });
}
