'use client';

import { Toaster } from 'sonner';

/**
 * No SessionProvider on purpose: nothing in the app reads the session on the client (pages get
 * it on the server, and signIn/signOut work without the provider). The provider fetched
 * /api/auth/session on every page load and again every time the window got focus, and each of
 * those went through Vercel to the laptop.
 */
export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <Toaster richColors position="top-right" />
    </>
  );
}
