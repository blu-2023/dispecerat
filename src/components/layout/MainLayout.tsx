"use client";

import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import Sidebar from "./Sidebar";
import Header from "./Header";
import AlertCenter from "@/components/alerts/AlertCenter";

export default function MainLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const isLoginPage = pathname === "/login";
  const isFullscreenWall = /^\/walls\/[^/]+$/.test(pathname) && !pathname.endsWith("/edit");

  // Printable event report: no chrome, so "Save as PDF" prints only the report.
  if (/^\/detections\/[^/]+\/report$/.test(pathname) || /^\/shift\/[^/]+$/.test(pathname) || pathname.startsWith("/crew/")) {
    return <>{children}</>;
  }

  if (isLoginPage) {
    return <>{children}</>;
  }

  // Fullscreen wall view: render children only (no chrome).
  // The AlertCenter is still mounted because the wall has its own per-tile
  // alert; global toast is suppressed inside AlertCenter on /walls/* routes.
  if (isFullscreenWall) {
    return <>{children}{session?.user && <AlertCenter />}</>;
  }

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="w-px bg-black min-h-screen" />
      <div className="flex-1 flex flex-col">
        <Header />
        <main className="flex-1 p-6 bg-slate-900">
          {session?.user?.must2fa && pathname !== "/security" && (
            <div className="mb-4 rounded border border-amber-700 bg-amber-900/20 p-3 text-sm text-amber-300">
              Organizația cere autentificare în doi pași. Până o activezi poți doar să vezi, nu și să modifici.{" "}
              <a href="/security" className="underline font-medium">Activează 2FA acum</a>
            </div>
          )}
          {children}
        </main>
      </div>
      {session?.user && <AlertCenter />}
    </div>
  );
}
