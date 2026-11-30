import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { and, eq } from 'drizzle-orm';
import { getDb } from '../../database/index';
import { localAuthOwnerTable, localAuthSessionsTable } from '../../database/tables';
import { parseEnvBool } from '../../envars';

const PASSWORD_MIN_LENGTH = 16;
const SCRYPT_COST = 32_768;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELIZATION = 1;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_MAX_MEMORY = 64 * 1024 * 1024;
const SALT_LENGTH = 16;
const SESSION_TOKEN_LENGTH = 32;
const WEB_IDLE_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const WEB_ABSOLUTE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const CLI_ABSOLUTE_TIMEOUT_MS = 30 * 24 * 60 * 60 * 1000;
const LOGIN_FAILURES_BEFORE_LOCKOUT = 5;
const INITIAL_LOCKOUT_SECONDS = 60;
const MAX_LOCKOUT_SECONDS = 15 * 60;
const DUMMY_SALT = Buffer.alloc(SALT_LENGTH, 1);

export type LocalAuthAudience = 'web' | 'cli';

export type LocalAuthStartupOptions = {
  authRequired: boolean;
  authDisabled: boolean;
  username?: string;
  password?: string;
  passwordFile?: string;
};

export type LocalAuthSessionResult = {
  token: string;
  username: string;
  audience: LocalAuthAudience;
  expiresAt: number;
};

export type LocalAuthLoginResult =
  | ({ status: 'success' } & LocalAuthSessionResult)
  | { status: 'invalid_credentials' }
  | { status: 'locked'; retryAfterSeconds: number };

export type LocalAuthIdentity = {
  username: string;
  audience: LocalAuthAudience;
  sessionId: string;
};

type PasswordDeriver = (
  password: string,
  salt: Buffer,
  keyLength: number,
  parameters: { cost: number; blockSize: number; parallelization: number },
) => Promise<Buffer>;

type LocalAuthServiceOptions = {
  now?: () => number;
  derivePassword?: PasswordDeriver;
};

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }

    this.active++;
    try {
      return await operation();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }
}

const passwordDerivationSemaphore = new Semaphore(4);

function deriveScrypt(
  password: string,
  salt: Buffer,
  keyLength: number,
  parameters: { cost: number; blockSize: number; parallelization: number },
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      salt,
      keyLength,
      {
        N: parameters.cost,
        r: parameters.blockSize,
        p: parameters.parallelization,
        maxmem: SCRYPT_MAX_MEMORY,
      },
      (error, derivedKey) => {
        if (error) {
          reject(error);
        } else {
          resolve(derivedKey);
        }
      },
    );
  });
}

function readEnvironmentOptions(): LocalAuthStartupOptions {
  return {
    authRequired: parseEnvBool(process.env.PROMPTFOO_AUTH_REQUIRED, false),
    authDisabled: parseEnvBool(process.env.PROMPTFOO_AUTH_DISABLE, false),
    username: process.env.PROMPTFOO_AUTH_INITIAL_USERNAME,
    password: process.env.PROMPTFOO_AUTH_INITIAL_PASSWORD,
    passwordFile: process.env.PROMPTFOO_AUTH_INITIAL_PASSWORD_FILE,
  };
}

function readBootstrapPassword(options: LocalAuthStartupOptions): string | undefined {
  if (options.passwordFile) {
    try {
      return readFileSync(options.passwordFile, 'utf8').replace(/\r?\n$/, '');
    } catch {
      throw new Error('Unable to read the local authentication bootstrap password file');
    }
  }
  return options.password;
}

function validateStrongPassword(password: string): void {
  if ([...password].length < PASSWORD_MIN_LENGTH) {
    throw new Error(`Password must contain at least ${PASSWORD_MIN_LENGTH} characters`);
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function parsePasswordHash(value: string): {
  salt: Buffer;
  hash: Buffer;
  cost: number;
  blockSize: number;
  parallelization: number;
} | null {
  const match = /^scrypt\$v1\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(value);
  if (!match) {
    return null;
  }

  return {
    cost: Number(match[1]),
    blockSize: Number(match[2]),
    parallelization: Number(match[3]),
    salt: Buffer.from(match[4], 'base64url'),
    hash: Buffer.from(match[5], 'base64url'),
  };
}

export class LocalAuthService {
  private readonly now: () => number;
  private readonly derivePassword: PasswordDeriver;
  private enabled = false;

  constructor(options: LocalAuthServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.derivePassword = options.derivePassword ?? deriveScrypt;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  private derive(
    password: string,
    salt: Buffer,
    keyLength: number,
    parameters = {
      cost: SCRYPT_COST,
      blockSize: SCRYPT_BLOCK_SIZE,
      parallelization: SCRYPT_PARALLELIZATION,
    },
  ): Promise<Buffer> {
    return passwordDerivationSemaphore.run(() =>
      this.derivePassword(password, salt, keyLength, parameters),
    );
  }

  private async createPasswordHash(password: string): Promise<string> {
    const salt = randomBytes(SALT_LENGTH);
    const hash = await this.derive(password, salt, SCRYPT_KEY_LENGTH);
    return [
      'scrypt',
      'v1',
      SCRYPT_COST,
      SCRYPT_BLOCK_SIZE,
      SCRYPT_PARALLELIZATION,
      salt.toString('base64url'),
      hash.toString('base64url'),
    ].join('$');
  }

  private async verifyPassword(password: string, encodedHash: string): Promise<boolean> {
    const parsed = parsePasswordHash(encodedHash);
    if (!parsed) {
      await this.derive(password, DUMMY_SALT, SCRYPT_KEY_LENGTH);
      return false;
    }

    const derived = await this.derive(password, parsed.salt, parsed.hash.length, {
      cost: parsed.cost,
      blockSize: parsed.blockSize,
      parallelization: parsed.parallelization,
    });
    return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  }

  async initialize(options: LocalAuthStartupOptions = readEnvironmentOptions()): Promise<boolean> {
    if (options.authDisabled) {
      this.enabled = false;
      return false;
    }

    const db = await getDb();
    const existingOwner = await this.getOwner();
    if (existingOwner) {
      this.enabled = true;
      return true;
    }

    if (!options.authRequired) {
      this.enabled = false;
      return false;
    }

    const username = options.username?.trim();
    const password = readBootstrapPassword(options);
    if (!username || password === undefined) {
      throw new Error('Local authentication is required, but bootstrap credentials are missing');
    }
    validateStrongPassword(password);

    const passwordHash = await this.createPasswordHash(password);
    const now = this.now();
    try {
      await db.insert(localAuthOwnerTable).values({
        id: 'owner',
        username,
        passwordHash,
        createdAt: now,
        updatedAt: now,
      });
    } catch (error) {
      // Multiple processes may start against the same new database. A winner
      // provisions the singleton; the others reuse it without resetting it.
      if (await this.getOwner()) {
        this.enabled = true;
        return true;
      }
      throw error;
    }

    this.enabled = true;
    return true;
  }

  private async getOwner() {
    const db = await getDb();
    const [owner] = await db
      .select()
      .from(localAuthOwnerTable)
      .where(eq(localAuthOwnerTable.id, 'owner'))
      .limit(1);
    return owner;
  }

  async login(
    username: string,
    password: string,
    audience: LocalAuthAudience,
  ): Promise<LocalAuthLoginResult> {
    const db = await getDb();
    const owner = await this.getOwner();
    if (!owner) {
      await this.derive(password, DUMMY_SALT, SCRYPT_KEY_LENGTH);
      return { status: 'invalid_credentials' };
    }

    const now = this.now();
    if (owner.lockedUntil !== null && owner.lockedUntil > now) {
      return {
        status: 'locked',
        retryAfterSeconds: Math.ceil((owner.lockedUntil - now) / 1000),
      };
    }

    const passwordMatches = await this.verifyPassword(password, owner.passwordHash);
    const token = randomBytes(SESSION_TOKEN_LENGTH).toString('base64url');
    const tokenHash = hashToken(token);
    const sessionId = randomBytes(16).toString('hex');

    return db.transaction(async (tx) => {
      const [currentOwner] = await tx
        .select()
        .from(localAuthOwnerTable)
        .where(eq(localAuthOwnerTable.id, 'owner'))
        .limit(1);
      if (!currentOwner || currentOwner.passwordHash !== owner.passwordHash) {
        return { status: 'invalid_credentials' };
      }

      const transactionTime = this.now();
      if (currentOwner.lockedUntil !== null && currentOwner.lockedUntil > transactionTime) {
        return {
          status: 'locked',
          retryAfterSeconds: Math.ceil((currentOwner.lockedUntil - transactionTime) / 1000),
        };
      }

      if (username === currentOwner.username && passwordMatches) {
        const expiresAt =
          transactionTime +
          (audience === 'web' ? WEB_ABSOLUTE_TIMEOUT_MS : CLI_ABSOLUTE_TIMEOUT_MS);
        await tx
          .update(localAuthOwnerTable)
          .set({ failedLoginCount: 0, lockoutLevel: 0, lockedUntil: null })
          .where(eq(localAuthOwnerTable.id, 'owner'));
        await tx.insert(localAuthSessionsTable).values({
          id: sessionId,
          ownerId: 'owner',
          tokenHash,
          audience,
          createdAt: transactionTime,
          lastActivityAt: transactionTime,
          expiresAt,
          revokedAt: null,
        });
        return {
          status: 'success',
          token,
          username: currentOwner.username,
          audience,
          expiresAt,
        };
      }

      const failedLoginCount = currentOwner.failedLoginCount + 1;
      const lockoutWasReached = currentOwner.lockedUntil !== null;
      let lockoutLevel = currentOwner.lockoutLevel;
      let lockedUntil: number | null = null;
      let result: LocalAuthLoginResult = { status: 'invalid_credentials' };

      if (failedLoginCount >= LOGIN_FAILURES_BEFORE_LOCKOUT) {
        if (lockoutWasReached) {
          lockoutLevel++;
        }
        const delaySeconds = Math.min(
          INITIAL_LOCKOUT_SECONDS * 2 ** lockoutLevel,
          MAX_LOCKOUT_SECONDS,
        );
        lockedUntil = transactionTime + delaySeconds * 1000;
        result = { status: 'locked', retryAfterSeconds: delaySeconds };
      }

      await tx
        .update(localAuthOwnerTable)
        .set({ failedLoginCount, lockoutLevel, lockedUntil })
        .where(eq(localAuthOwnerTable.id, 'owner'));
      return result;
    });
  }

  async validateSession(
    token: string,
    audience: LocalAuthAudience,
  ): Promise<LocalAuthIdentity | null> {
    if (!token || token.length > 256) {
      return null;
    }

    const db = await getDb();
    const tokenHash = hashToken(token);
    const [session] = await db
      .select()
      .from(localAuthSessionsTable)
      .where(eq(localAuthSessionsTable.tokenHash, tokenHash))
      .limit(1);

    const now = this.now();
    if (
      !session ||
      session.audience !== audience ||
      session.revokedAt !== null ||
      session.expiresAt <= now ||
      (audience === 'web' && now - session.lastActivityAt >= WEB_IDLE_TIMEOUT_MS)
    ) {
      return null;
    }

    const [owner] = await db
      .select()
      .from(localAuthOwnerTable)
      .where(eq(localAuthOwnerTable.id, session.ownerId))
      .limit(1);
    if (!owner) {
      return null;
    }

    if (audience === 'web') {
      await db
        .update(localAuthSessionsTable)
        .set({ lastActivityAt: now })
        .where(eq(localAuthSessionsTable.id, session.id));
    }

    return { username: owner.username, audience, sessionId: session.id };
  }

  async isSessionActive(sessionId: string, audience: LocalAuthAudience): Promise<boolean> {
    if (!sessionId) {
      return false;
    }

    const db = await getDb();
    const [session] = await db
      .select()
      .from(localAuthSessionsTable)
      .where(eq(localAuthSessionsTable.id, sessionId))
      .limit(1);
    const now = this.now();
    if (
      !session ||
      session.audience !== audience ||
      session.revokedAt !== null ||
      session.expiresAt <= now ||
      (audience === 'web' && now - session.lastActivityAt >= WEB_IDLE_TIMEOUT_MS)
    ) {
      return false;
    }

    return Boolean(await this.getOwner());
  }

  async logout(token: string, audience?: LocalAuthAudience): Promise<void> {
    if (!token || token.length > 256) {
      return;
    }
    const db = await getDb();
    await db
      .update(localAuthSessionsTable)
      .set({ revokedAt: this.now() })
      .where(
        audience
          ? and(
              eq(localAuthSessionsTable.tokenHash, hashToken(token)),
              eq(localAuthSessionsTable.audience, audience),
            )
          : eq(localAuthSessionsTable.tokenHash, hashToken(token)),
      );
  }

  async resetPassword(password: string): Promise<void> {
    validateStrongPassword(password);
    const db = await getDb();
    const owner = await this.getOwner();
    if (!owner) {
      throw new Error('No local authentication owner has been initialized');
    }
    const passwordHash = await this.createPasswordHash(password);
    const now = this.now();
    await db.transaction(async (tx) => {
      await tx
        .update(localAuthOwnerTable)
        .set({
          passwordHash,
          failedLoginCount: 0,
          lockoutLevel: 0,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(localAuthOwnerTable.id, 'owner'));
      await tx
        .update(localAuthSessionsTable)
        .set({ revokedAt: now })
        .where(eq(localAuthSessionsTable.ownerId, 'owner'));
    });
  }
}

export const localAuthService = new LocalAuthService();
