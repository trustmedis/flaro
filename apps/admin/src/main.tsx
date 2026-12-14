import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ClerkProvider } from '@clerk/clerk-react';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Router } from 'wouter';
import './index.css';
import '@/siteplane/components/code/code-highlight';
import { SiteplaneUIProvider } from '@/siteplane/system/provider/siteplane-ui-provider';
import { ToastProvider } from '@/siteplane/components/toast';
import App from './app';
import { notify } from './notify';

const PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
if (!PUBLISHABLE_KEY) {
  throw new Error('Missing VITE_CLERK_PUBLISHABLE_KEY — set it in apps/admin/.env');
}

// The app lives under /admin — bounce anything outside it back inside,
// mirroring the worker-side redirect in production.
if (!location.pathname.startsWith('/admin')) {
  location.replace(
    `/admin${location.pathname === '/' ? '/' : location.pathname}${location.search}${location.hash}`,
  );
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => notify.error(error instanceof Error ? error.message : String(error)),
  }),
});

const root = document.getElementById('root');
if (!root) {throw new Error('missing #root element');}
createRoot(root).render(
  <StrictMode>
    <ClerkProvider
      publishableKey={PUBLISHABLE_KEY}
      afterSignOutUrl="/admin/"
      signInFallbackRedirectUrl="/admin/"
      signUpFallbackRedirectUrl="/admin/"
    >
      <SiteplaneUIProvider data-theme="light">
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <Router base="/admin">
              <App />
            </Router>
          </ToastProvider>
        </QueryClientProvider>
      </SiteplaneUIProvider>
    </ClerkProvider>
  </StrictMode>,
);
