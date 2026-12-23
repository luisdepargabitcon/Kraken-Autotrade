import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary";
import App from "./App";
import "./index.css";
import { installFinancialIdempotencyInterceptor } from "./lib/financialIdempotency";
import { installAuthV2FetchInterceptor } from "./lib/authV2Fetch";

// Identidad durable obligatoria en acciones financieras: toda mutación a
// rutas financieras lleva x-idempotency-key (el servidor rechaza con 428 en
// caso contrario). Instalado antes de montar React.
installFinancialIdempotencyInterceptor();
// Sesión persistente: lecturas same-origin /api/* del bundle reciben el Bearer
// authV2 si falta (solo GET/HEAD/OPTIONS, nunca a otros orígenes, nunca
// dispara renovación). Instalado antes de montar React.
installAuthV2FetchInterceptor();

const rootElement = document.getElementById("root");

if (!rootElement) {
  console.error("[FATAL] Root element not found");
  document.body.innerHTML = '<div style="color:white;padding:20px;">Error: Root element not found. Please reload.</div>';
} else {
  try {
    createRoot(rootElement).render(
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    );
  } catch (e) {
    console.error("[FATAL] Error mounting React app:", e);
    document.body.innerHTML = `<div style="color:white;padding:20px;">Error mounting app: ${e}. Please reload.</div>`;
  }
}
