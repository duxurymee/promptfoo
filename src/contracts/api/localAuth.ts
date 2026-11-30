import { z } from 'zod';

export const LocalAuthCredentialsSchema = z.object({
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024),
});

export const LocalAuthLoginResponseSchema = z.object({
  success: z.literal(true),
  username: z.string(),
  expiresAt: z.number().int().positive(),
});

export const LocalAuthCliLoginResponseSchema = LocalAuthLoginResponseSchema.extend({
  token: z.string().min(40),
});

export const LocalAuthSessionResponseSchema = z.object({
  authRequired: z.boolean(),
  authenticated: z.boolean(),
  username: z.string().optional(),
});

export const LocalAuthCliSessionResponseSchema = z.object({
  valid: z.boolean(),
  username: z.string().optional(),
});

export const LocalAuthLogoutResponseSchema = z.object({
  success: z.literal(true),
});

export const LocalAuthSchemas = {
  Credentials: {
    Request: LocalAuthCredentialsSchema,
  },
  Login: {
    Response: LocalAuthLoginResponseSchema,
  },
  Session: {
    Response: LocalAuthSessionResponseSchema,
  },
  Logout: {
    Response: LocalAuthLogoutResponseSchema,
  },
  CliLogin: {
    Response: LocalAuthCliLoginResponseSchema,
  },
  CliSession: {
    Response: LocalAuthCliSessionResponseSchema,
  },
} as const;

export type LocalAuthCredentials = z.infer<typeof LocalAuthCredentialsSchema>;
export type LocalAuthLoginResponse = z.infer<typeof LocalAuthLoginResponseSchema>;
export type LocalAuthCliLoginResponse = z.infer<typeof LocalAuthCliLoginResponseSchema>;
export type LocalAuthSessionResponse = z.infer<typeof LocalAuthSessionResponseSchema>;
export type LocalAuthCliSessionResponse = z.infer<typeof LocalAuthCliSessionResponseSchema>;
export type LocalAuthLogoutResponse = z.infer<typeof LocalAuthLogoutResponseSchema>;
