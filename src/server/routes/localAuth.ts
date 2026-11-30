import { Router } from 'express';
import { LocalAuthSchemas } from '../../contracts/api/localAuth';
import {
  isExpressLocalAuthRequestSecure,
  LOCAL_AUTH_COOKIE_NAME,
  readLocalAuthCookie,
} from '../middleware/localAuth';
import {
  type LocalAuthLoginResult,
  type LocalAuthService,
  localAuthService,
} from '../services/localAuthService';
import { replyValidationError } from '../utils/errors';
import type { Request, Response } from 'express';
import type { Server as SocketIOServer } from 'socket.io';

const WEB_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function readBearerToken(req: Request): string | undefined {
  const authorization = req.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) {
    return undefined;
  }
  return authorization.slice('Bearer '.length).trim() || undefined;
}

function rejectInsecureRemoteRequest(req: Request, res: Response): boolean {
  if (isExpressLocalAuthRequestSecure(req)) {
    return false;
  }
  res.status(400).json({ error: 'HTTPS is required for remote authentication' });
  return true;
}

function replyLoginFailure(
  res: Response,
  result: Exclude<LocalAuthLoginResult, { status: 'success' }>,
) {
  if (result.status === 'locked') {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
    res.status(429).json({ error: 'Invalid username or password' });
    return;
  }
  res.status(401).json({ error: 'Invalid username or password' });
}

export function createLocalAuthRouter(service: LocalAuthService = localAuthService) {
  const router = Router();

  router.get('/session', async (req: Request, res: Response): Promise<void> => {
    let identity = null;
    if (service.isEnabled) {
      const token = readLocalAuthCookie(req.headers.cookie);
      identity = token ? await service.validateSession(token, 'web') : null;
    }

    res.json(
      LocalAuthSchemas.Session.Response.parse({
        authRequired: service.isEnabled,
        authenticated: identity !== null,
        ...(identity ? { username: identity.username } : {}),
      }),
    );
  });

  router.post('/login', async (req: Request, res: Response): Promise<void> => {
    if (rejectInsecureRemoteRequest(req, res)) {
      return;
    }
    if (!service.isEnabled) {
      res.status(404).json({ error: 'Local authentication is not enabled' });
      return;
    }

    const bodyResult = LocalAuthSchemas.Credentials.Request.safeParse(req.body);
    if (!bodyResult.success) {
      replyValidationError(res, bodyResult.error);
      return;
    }

    const result = await service.login(bodyResult.data.username, bodyResult.data.password, 'web');
    if (result.status !== 'success') {
      replyLoginFailure(res, result);
      return;
    }

    res.cookie(LOCAL_AUTH_COOKIE_NAME, result.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: '/',
      maxAge: WEB_COOKIE_MAX_AGE_MS,
    });
    res.json(
      LocalAuthSchemas.Login.Response.parse({
        success: true,
        username: result.username,
        expiresAt: result.expiresAt,
      }),
    );
  });

  router.post('/logout', async (req: Request, res: Response): Promise<void> => {
    if (service.isEnabled && rejectInsecureRemoteRequest(req, res)) {
      return;
    }

    const token = readLocalAuthCookie(req.headers.cookie);
    const identity =
      service.isEnabled && token ? await service.validateSession(token, 'web') : null;
    if (token) {
      await service.logout(token, 'web');
    }

    res.cookie(LOCAL_AUTH_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: '/',
      maxAge: 0,
    });

    if (identity) {
      const io = req.app.locals.socketIo as SocketIOServer | undefined;
      io?.in(`local-auth-session:${identity.sessionId}`).disconnectSockets(true);
    }

    res.json(LocalAuthSchemas.Logout.Response.parse({ success: true }));
  });

  router.post('/cli/login', async (req: Request, res: Response): Promise<void> => {
    if (rejectInsecureRemoteRequest(req, res)) {
      return;
    }
    if (!service.isEnabled) {
      res.status(404).json({ error: 'Local authentication is not enabled' });
      return;
    }

    const bodyResult = LocalAuthSchemas.Credentials.Request.safeParse(req.body);
    if (!bodyResult.success) {
      replyValidationError(res, bodyResult.error);
      return;
    }

    const result = await service.login(bodyResult.data.username, bodyResult.data.password, 'cli');
    if (result.status !== 'success') {
      replyLoginFailure(res, result);
      return;
    }

    res.json(
      LocalAuthSchemas.CliLogin.Response.parse({
        success: true,
        username: result.username,
        expiresAt: result.expiresAt,
        token: result.token,
      }),
    );
  });

  router.get('/cli/session', async (req: Request, res: Response): Promise<void> => {
    if (service.isEnabled && rejectInsecureRemoteRequest(req, res)) {
      return;
    }

    const token = readBearerToken(req);
    const identity =
      service.isEnabled && token ? await service.validateSession(token, 'cli') : null;
    res.json(
      LocalAuthSchemas.CliSession.Response.parse({
        valid: identity !== null,
        ...(identity ? { username: identity.username } : {}),
      }),
    );
  });

  router.post('/cli/logout', async (req: Request, res: Response): Promise<void> => {
    if (service.isEnabled && rejectInsecureRemoteRequest(req, res)) {
      return;
    }
    const token = readBearerToken(req);
    if (token) {
      await service.logout(token, 'cli');
    }
    res.json(LocalAuthSchemas.Logout.Response.parse({ success: true }));
  });

  return router;
}

export const localAuthRouter = createLocalAuthRouter();
