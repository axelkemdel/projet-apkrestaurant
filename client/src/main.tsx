import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./i18n";
import { App } from "./App";
import { ErrorBoundary, clearStaleChunkFlag } from "./components/ErrorBoundary";
import { reportWebVitals } from "./lib/vitals";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);

reportWebVitals();
// Page chargée correctement : réarme le rechargement automatique après une mise à jour
window.addEventListener("load", () => setTimeout(clearStaleChunkFlag, 10_000));
