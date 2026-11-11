import { Navigate, createBrowserRouter, type RouteObject } from 'react-router';
import { AppShell } from './components/layout/AppShell';
import { LoginPage } from './features/auth/LoginPage';
import { RequireAuth } from './features/auth/RequireAuth';
import { NotFound } from './pages/NotFound';
import { ScheduledPage } from './pages/ScheduledPage';

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    // Everything below needs a signed-in user.
    element: <RequireAuth />,
    children: [
      {
        element: <AppShell />,
        children: [
          { index: true, element: <Navigate to="/scheduled" replace /> },
          { path: 'scheduled', element: <ScheduledPage /> },
        ],
      },
    ],
  },
  { path: '*', element: <NotFound /> },
];

export const createRouter = () => createBrowserRouter(routes);
