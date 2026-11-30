import { useEffect } from 'react';

import { Spinner } from '@app/components/ui/spinner';
import { ROUTES } from '@app/constants/routes';
import { useLocalAuthStore } from '@app/stores/localAuthStore';
import { Navigate, Outlet, useLocation } from 'react-router';

export default function AuthGuard() {
  const authRequired = useLocalAuthStore((state) => state.authRequired);
  const authenticated = useLocalAuthStore((state) => state.authenticated);
  const isLoading = useLocalAuthStore((state) => state.isLoading);
  const fetchSession = useLocalAuthStore((state) => state.fetchSession);
  const location = useLocation();

  useEffect(() => {
    if (isLoading) {
      void fetchSession();
    }
  }, [fetchSession, isLoading]);

  if (isLoading || authRequired === null) {
    return (
      <div className="flex min-h-screen items-center justify-center" role="status">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!authRequired || authenticated) {
    return <Outlet />;
  }

  const redirect = `${location.pathname}${location.search}${location.hash}`;
  return <Navigate to={`${ROUTES.LOGIN}?redirect=${encodeURIComponent(redirect)}`} replace />;
}
