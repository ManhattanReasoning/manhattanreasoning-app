import { createContext, useContext, type ReactNode } from "react";
import { Link } from "react-router-dom";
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
