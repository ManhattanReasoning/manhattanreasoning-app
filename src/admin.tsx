import { createContext, useContext, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { probeAdmin } from "./api";
import { ToastProvider } from "./components/AdminAction";
import { Loading } from "./components/Bits";
import { useResource } from "./useResource";

/** undefined while the check is running, then true or false. */
export const AdminContext = createContext<boolean | undefined>(undefined);

/** Asks the API once whether this sign-in is an admin; the admin pages and nav link hang off it. */
export function AdminProvider({ children }: { children: ReactNode }) {
  const probe = useResource(probeAdmin);
  return (
    <AdminContext.Provider value={probe.loading ? undefined : probe.data === true}>
      <ToastProvider>{children}</ToastProvider>
    </AdminContext.Provider>
  );
}

export const useIsAdmin = () => useContext(AdminContext);

/** The admin view is the /admin part of the app. The URL is the only place the view lives. */
export const isAdminPath = (pathname: string) => pathname === "/admin" || pathname.startsWith("/admin/");

/** Is the app in the admin view? Only an admin can be in it. */
export function useAdminView(): boolean {
  const isAdmin = useIsAdmin();
  return isAdmin === true && isAdminPath(useLocation().pathname);
}

/**
 * Where a build's page is. The admin view has its own copy under /admin, so opening a build from
 * an admin page keeps the admin view instead of dropping back to the user one.
 */
export function buildPath(jobId: string, adminView: boolean): string {
  return `${adminView ? "/admin" : ""}/builds/${encodeURIComponent(jobId)}`;
}

/** `buildPath` for the view the app is in now; for links shared by both views. */
export function useBuildPath(): (jobId: string) => string {
  const adminView = useAdminView();
  return (jobId) => buildPath(jobId, adminView);
}

/**
 * Shows its children only to admins; everyone else is told the page is admin-only. This only
 * decides what to draw: the API refuses every /admin call from a non-admin regardless.
 */
export function AdminOnly({ children }: { children: ReactNode }) {
  const isAdmin = useIsAdmin();
  if (isAdmin === undefined) return <Loading what="the admin pages" />;
  if (!isAdmin) {
    return (
      <div className="state state-empty" role="alert">
        <p><strong>Not authorized.</strong> This page is for Manhattan Reasoning admins, and this account is not one.</p>
        <Link to="/">Go to your dashboard</Link>
      </div>
    );
  }
  return <>{children}</>;
}
