import { Navigate, createBrowserRouter, useLocation, type RouteObject } from 'react-router';
import { AppShell } from './components/layout/AppShell';
import { LoginPage } from './features/auth/LoginPage';
import { RequireAuth } from './features/auth/RequireAuth';
import { ComposePage } from './pages/ComposePage';
import { EmailDetailPage } from './pages/EmailDetailPage';
import { NotFound } from './pages/NotFound';
import { ScheduledPage } from './pages/ScheduledPage';
import { SentPage } from './pages/SentPage';

/** `/` goes to the dashboard and keeps the query string, for example Slack's `?slack=error`. */
function HomeRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: '/scheduled', search }} replace />;
}

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    // Everything below needs a signed-in user.
    element: <RequireAuth />,
    children: [
      {
        // The dashboard: sidebar plus the Scheduled or Sent list.
        element: <AppShell />,
        children: [
          { index: true, element: <HomeRedirect /> },
          { path: 'scheduled', element: <ScheduledPage /> },
          { path: 'sent', element: <SentPage /> },
        ],
      },
      // Full-width pages with no sidebar, as in the design.
      { path: 'compose', element: <ComposePage /> },
      { path: 'emails/:id', element: <EmailDetailPage /> },
    ],
  },
  { path: '*', element: <NotFound /> },
];

export const createRouter = () => createBrowserRouter(routes);
