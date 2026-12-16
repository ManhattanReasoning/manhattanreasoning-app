import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Route, Routes, useMatch } from "react-router-dom";
import { App } from "./App";
import { PlayPage } from "./pages/Play";
import { takeLoginError } from "./returnTo";
import { SessionProvider } from "./session";
import "./styles.css";

// A failed GitHub sign-in lands on "/?login_error=<code>". Read it once and
// clean the address bar so a reload does not show the error again.
const loginError = takeLoginError(window.location, (url) =>
  window.history.replaceState(null, "", url),
);

/** A share link's page is public: it never asks who is signed in. */
function Root() {
  if (useMatch("/play/:token")) {
    return (
      <Routes>
        <Route path="/play/:token" element={<PlayPage />} />
      </Routes>
    );
  }
  return (
    <SessionProvider>
      <App loginError={loginError} />
    </SessionProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HashRouter>
      <Root />
    </HashRouter>
  </StrictMode>,
);
