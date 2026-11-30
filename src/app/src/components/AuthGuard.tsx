import { useEffect, useRef } from 'react';

import { Spinner } from '@app/components/ui/spinner';
import { ROUTES } from '@app/constants/routes';
import { useLocalAuthStore } from '@app/stores/localAuthStore';
import { LOCAL_AUTH_UNAUTHORIZED_EVENT } from '@app/utils/api';
import { Navigate, Outlet, useLocation } from 'react-router';

export default function AuthGuard() {
  const authRequired = useLocalAuthStore((state) => state.authRequired);
  const authenticated = useLocalAuthStore((state) => state.authenticated);
  const isLoading = useLocalAuthStore((state) => state.isLoading);
  const fetchSession = useLocalAuthStore((state) => state.fetchSession);
  const location = useLocation();
  const sessionRefreshInProgress = useRef(false);

  useEffect(() => {
    if (isLoading) {
      void fetchSession();
    }
  }, [fetchSession, isLoading]);

  useEffect(() => {
    const revalidateSession = () => {
      if (useLocalAuthStore.getState().isLoading || sessionRefreshInProgress.current) {
        return;
      }
      sessionRefreshInProgress.current = true;
      void fetchSession().finally(() => {
        sessionRefreshInProgress.current = false;
      });
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        revalidateSession();
      }
    };

    window.addEventListener(LOCAL_AUTH_UNAUTHORIZED_EVENT, revalidateSession);
    window.addEventListener('focus', revalidateSession);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener(LOCAL_AUTH_UNAUTHORIZED_EVENT, revalidateSession);
      window.removeEventListener('focus', revalidateSession);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [fetchSession]);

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
