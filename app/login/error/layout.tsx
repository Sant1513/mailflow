import { SeasonShell } from '@/components/season/SeasonShell'; // season

/** Lets the sign-in error page (a client page) wear the festive look too. */
export default function LoginErrorLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SeasonShell /> {/* season */}
      {children}
    </>
  );
}
