import { lazy, Suspense } from "react";
import { useLocation } from "react-router-dom";
import { signInUrl } from "../api";
import { Logo, Notice } from "../components/Bits";
import { explainLoginError, isBetaListError } from "../messages";
import { toReturnTo } from "../returnTo";

// Compiled in only for `npm run dev`. `import.meta.env.DEV` is a build-time
// constant, so the production bundle contains neither this branch nor the
// module behind it (CI greps dist/ to prove it).
const DevSignIn = import.meta.env.DEV ? lazy(() => import("../dev/DevSignIn")) : null;

export function Landing({ loginError, expired }: { loginError: string | null; expired: boolean }) {
  const location = useLocation();
  const returnTo = toReturnTo(`${location.pathname}${location.search}`);
  const forCli = location.pathname === "/cli-login";

  return (
    <main className="landing">
      <div className="landing-card">
        <Logo withName />
        {forCli ? (
          <>
            <h1>Sign in to finish <code>mrg login</code>.</h1>
            <p className="lede">
              Sign in with GitHub, then approve the command line on the next page.
            </p>
          </>
        ) : (
          <>
            <h1>Start with a real FPGA.</h1>
            <p className="lede">
              Sign in with GitHub to run a design in your browser. Your free plan includes
              15 board minutes and 60 cloud build minutes every month. No card required.
            </p>
          </>
        )}

        {loginError ? (
          <Notice tone="bad">
            <p>{explainLoginError(loginError)}</p>
            {isBetaListError(loginError) ? (
              <p>
                <a href="mailto:hello@manhattanreasoning.com">Contact support</a> if this is unexpected.
              </p>
            ) : null}
          </Notice>
        ) : expired ? (
          <Notice tone="warn">
            <p>Your session ended. Sign in again to pick up where you were.</p>
          </Notice>
        ) : null}

        <a className="btn btn-primary btn-large" href={signInUrl(returnTo)}>
          Sign in with GitHub
        </a>

        {DevSignIn ? (
          <Suspense fallback={null}>
            <DevSignIn />
          </Suspense>
        ) : null}
      </div>
    </main>
  );
}
