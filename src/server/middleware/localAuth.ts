import { type LocalAuthService, localAuthService } from '../services/localAuthService';
import { isOriginExplicitlyAllowed } from './csrfProtection';
import type { NextFunction, Request, Response } from 'express';
import type { Socket } from 'socket.io';

export const LOCAL_AUTH_COOKIE_NAME = 'promptfoo_local_auth';

export type SecureLocalAuthRequest = {
  secure?: boolean;
  encrypted?: boolean;
  remoteAddress?: string;
  forwardedProto?: string | string[];
  forwardedFor?: string | string[];
};

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) {
    return false;
  }
  const normalizedAddress = address.startsWith('::ffff:') ? address.slice(7) : address;
  return (
    normalizedAddress === '::1' ||
    normalizedAddress === '127.0.0.1' ||
    normalizedAddress.startsWith('127.')
  );
}

function firstForwardedProtocol(value: string | string[] | undefined): string | undefined {
  const firstValue = Array.isArray(value) ? value[0] : value;
  return firstValue?.split(',')[0]?.trim().toLowerCase();
}

function getForwardedProtocol(
  request: SecureLocalAuthRequest,
  isTrustedProxy: (address: string) => boolean,
): 'http' | 'https' {
  if (request.secure || request.encrypted) {
    return 'https';
  }
  if (
    request.remoteAddress &&
    isTrustedProxy(request.remoteAddress) &&
    firstForwardedProtocol(request.forwardedProto) === 'https'
  ) {
    return 'https';
  }
  return 'http';
}

export function isSecureLocalAuthRequest(
  request: SecureLocalAuthRequest,
  isTrustedProxy: (address: string) => boolean = () => false,
): boolean {
  if (getForwardedProtocol(request, isTrustedProxy) === 'https') {
    return true;
  }

  const hasForwardingHeaders = Boolean(request.forwardedProto || request.forwardedFor);
  return isLoopbackAddress(request.remoteAddress) && !hasForwardingHeaders;
}

function getRequestSecurityContext(req: Request): SecureLocalAuthRequest {
  return {
    secure: req.secure,
    encrypted: 'encrypted' in req.socket && Boolean(req.socket.encrypted),
    remoteAddress: req.socket.remoteAddress,
    forwardedProto: req.headers['x-forwarded-proto'],
    forwardedFor: req.headers['x-forwarded-for'],
  };
}

export function isExpressLocalAuthRequestSecure(req: Request): boolean {
  // Express only sets req.secure from forwarded headers when trust proxy was
  // explicitly configured by the operator.
  return isSecureLocalAuthRequest(getRequestSecurityContext(req));
}

export function readLocalAuthCookie(header: string | undefined): string | undefined {
  if (!header) {
    return undefined;
  }

  const cookiePrefix = `${LOCAL_AUTH_COOKIE_NAME}=`;
  const entry = header
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(cookiePrefix));
  if (!entry) {
    return undefined;
  }

  try {
    return decodeURIComponent(entry.slice(cookiePrefix.length));
  } catch {
    return undefined;
  }
}

function isLocalAuthOriginAllowed(origin: string | undefined, requestOrigin: string): boolean {
  return !origin || origin === requestOrigin || isOriginExplicitlyAllowed(origin);
}

export function createLocalAuthMiddleware(service: LocalAuthService = localAuthService) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!service.isEnabled) {
      next();
      return;
    }

    if (!isExpressLocalAuthRequestSecure(req)) {
      res.status(400).json({ error: 'HTTPS is required for remote authentication' });
      return;
    }

    try {
      const token = readLocalAuthCookie(req.headers.cookie);
      const identity = token ? await service.validateSession(token, 'web') : null;
      if (!identity) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      res.locals.localAuth = identity;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function createLocalAuthSocketMiddleware(
  service: LocalAuthService = localAuthService,
  isTrustedProxy: (address: string) => boolean = () => false,
) {
  return (socket: Socket, next: (error?: Error) => void): void => {
    if (!service.isEnabled) {
      next();
      return;
    }

    const request = socket.request;
    const securityContext: SecureLocalAuthRequest = {
      encrypted: 'encrypted' in request.socket && Boolean(request.socket.encrypted),
      remoteAddress: request.socket.remoteAddress,
      forwardedProto: request.headers['x-forwarded-proto'],
      forwardedFor: request.headers['x-forwarded-for'],
    };
    const protocol = getForwardedProtocol(securityContext, isTrustedProxy);
    if (!isSecureLocalAuthRequest(securityContext, isTrustedProxy)) {
      next(new Error('HTTPS is required for remote authentication'));
      return;
    }

    const host = request.headers.host;
    if (!host || !isLocalAuthOriginAllowed(request.headers.origin, `${protocol}://${host}`)) {
      next(new Error('Origin is not allowed'));
      return;
    }

    const token = readLocalAuthCookie(request.headers.cookie);
    if (!token) {
      next(new Error('Authentication required'));
      return;
    }

    void service
      .validateSession(token, 'web')
      .then((identity) => {
        if (!identity) {
          next(new Error('Authentication required'));
          return;
        }
        socket.data.localAuth = identity;
        next();
      })
      .catch(() => next(new Error('Authentication required')));
  };
}
