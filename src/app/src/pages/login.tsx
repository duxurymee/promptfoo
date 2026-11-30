import { useEffect, useState } from 'react';

import logoPanda from '@app/assets/logo.svg';
import { Button } from '@app/components/ui/button';
import { Card } from '@app/components/ui/card';
import { HelperText } from '@app/components/ui/helper-text';
import { Input } from '@app/components/ui/input';
import { Label } from '@app/components/ui/label';
import { Spinner } from '@app/components/ui/spinner';
import { EVAL_ROUTES, ROUTES } from '@app/constants/routes';
import { usePageMeta } from '@app/hooks/usePageMeta';
import { useLocalAuthStore } from '@app/stores/localAuthStore';
import { Link, useLocation, useNavigate } from 'react-router';

function getSafeRedirect(search: string): string {
  const redirect = new URLSearchParams(search).get('redirect');
  if (!redirect || !redirect.startsWith('/') || redirect.includes('\\')) {
    return EVAL_ROUTES.ROOT;
  }

  try {
    const url = new URL(redirect, window.location.origin);
    if (url.origin === window.location.origin && !redirect.startsWith('//')) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    // Use the default route for malformed or unsafe redirect values.
  }

  return EVAL_ROUTES.ROOT;
}

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const authRequired = useLocalAuthStore((state) => state.authRequired);
  const authenticated = useLocalAuthStore((state) => state.authenticated);
  const isLoading = useLocalAuthStore((state) => state.isLoading);
  const fetchSession = useLocalAuthStore((state) => state.fetchSession);
  const login = useLocalAuthStore((state) => state.login);
  const location = useLocation();
  const navigate = useNavigate();
  const redirect = getSafeRedirect(location.search);

  usePageMeta({
    title: 'Sign in to Promptfoo',
    description: 'Sign in to your self-hosted Promptfoo instance',
  });

  useEffect(() => {
    if (isLoading) {
      void fetchSession();
    }
  }, [fetchSession, isLoading]);

  useEffect(() => {
    if (!isLoading && (!authRequired || authenticated)) {
      navigate(redirect, { replace: true });
    }
  }, [authRequired, authenticated, isLoading, navigate, redirect]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    const success = await login(username, password);
    setIsSubmitting(false);
    if (success) {
      navigate(redirect, { replace: true });
    } else {
      setError('Unable to sign in. Check your username and password, then try again.');
    }
  }

  if (isLoading || !authRequired || authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center" role="status">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md">
        <Card className="p-8">
          <div className="mb-8 flex flex-col items-center space-y-4 text-center">
            <div className="flex items-center gap-2">
              <img src={logoPanda} alt="Promptfoo" className="size-10" />
              <h1 className="text-2xl font-semibold tracking-tight">promptfoo</h1>
            </div>
            <h2 className="text-xl text-foreground">Sign in to your instance</h2>
            <p className="max-w-sm text-sm text-muted-foreground">
              Use the owner account configured by your deployment administrator.
            </p>
          </div>

          <form onSubmit={handleSubmit}>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="username">Username</Label>
                <Input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoFocus
                  required
                  disabled={isSubmitting}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  disabled={isSubmitting}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                {error && (
                  <HelperText error role="alert">
                    {error}
                  </HelperText>
                )}
              </div>
              <Button type="submit" className="w-full" size="lg" disabled={isSubmitting}>
                {isSubmitting ? (
                  <>
                    <Spinner size="sm" />
                    <span>Signing in…</span>
                  </>
                ) : (
                  'Sign in'
                )}
              </Button>
            </div>
          </form>

          <div className="mt-8 border-t border-border pt-6 text-center">
            <Link to={ROUTES.CLOUD_LOGIN} className="text-sm text-primary hover:underline">
              Sign in with a Promptfoo Cloud API key
            </Link>
          </div>
        </Card>
      </div>
    </main>
  );
}
