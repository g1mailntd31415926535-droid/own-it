import { lazy, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router-dom";
import "./index.css";
import { PrefsProvider } from "./app/prefs";
import Shell from "./app/Shell";
import { db } from "./db/db";

// lazy-loaded sections: only the page in use is downloaded/parsed
const Listen = lazy(() => import("./pages/listen/ListenPage"));
const Library = lazy(() => import("./pages/library/LibraryPage"));
const SessionView = lazy(() => import("./pages/library/SessionView"));
const Challenge = lazy(() => import("./pages/challenge/ChallengePage"));
const Progress = lazy(() => import("./pages/progress/ProgressPage"));
const Settings = lazy(() => import("./pages/settings/SettingsPage"));

const router = createBrowserRouter([
  {
    path: "/",
    element: <Shell />,
    children: [
      { index: true, element: <Navigate to="/listen" replace /> },
      { path: "listen", element: <Listen /> },
      { path: "library", element: <Library /> },
      { path: "library/session/:id", element: <SessionView /> },
      { path: "challenge", element: <Challenge /> },
      { path: "progress", element: <Progress /> },
      { path: "settings", element: <Settings /> },
      { path: "*", element: <Navigate to="/listen" replace /> },
    ],
  },
]);

// one-time migration of the language preference saved by the v0.3 test bench (localStorage)
(async () => {
  try {
    const old = localStorage.getItem("speech-engine.language");
    if (old && !(await db.prefs.get("language"))) await db.prefs.put({ key: "language", value: old });
  } catch {
    /* storage unavailable */
  }
})();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PrefsProvider>
      <RouterProvider router={router} />
    </PrefsProvider>
  </StrictMode>,
);
