import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes, initializeWebSockets } from "./routes";
import { serveStatic } from "./static";
import { createServer } from "http";
import { logStreamService } from "./services/logStreamService";
import { log } from "./utils/logger";
import { MarketDataService } from "./services/MarketDataService";
import { startScheduler as startAmaScheduler, stopScheduler as stopAmaScheduler } from "./services/ama/amaSchedulerRunner";
import { startDurableReconciliationScheduler, stopDurableReconciliationScheduler } from "./services/spotAiForwardTwin/spotAiDurableTrainingStore";
import fs from "fs";
import path from "path";

// BUILD STAMP: Log commit hash at startup for debugging
const versionFile = path.join(process.cwd(), 'VERSION');
let buildCommit = 'unknown';
try {
  if (fs.existsSync(versionFile)) {
    buildCommit = fs.readFileSync(versionFile, 'utf-8').trim();
  }
} catch (e) { /* ignore */ }
console.log(`[startup] BUILD_COMMIT: ${buildCommit}`);

logStreamService.initialize();

const app = express();
const httpServer = createServer(app);

initializeWebSockets(httpServer);

// Body parsers - IMPORTANTE: solo una vez y en este orden
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: false, limit: '10mb' }));

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (capturedJsonResponse) {
        logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  await registerRoutes(httpServer, app);

  // Perfil seguro QA/STAGING (NEXA_SAFE_PROFILE): sin writers de fondo
  const { isSafeProfile } = await import("./config/safeProfile");
  const safeProfile = isSafeProfile();

  // Cleanup de velas antiguas (retención) - máximo 1 vez cada 24h por throttle interno
  if (!safeProfile) {
  MarketDataService.cleanupOldCandles().catch((err) => {
    console.warn("[startup] Candle retention cleanup failed (non-blocking):", err);
  });

  // Scheduler diario para cleanup de velas (24h = 86400000ms)
  // Non-blocking: errores solo se loguean, no rompen la app
  setInterval(() => {
    MarketDataService.cleanupOldCandles()
      .then((deleted) => {
        if (deleted > 0) {
          console.log(`[MARKET_CANDLES][RETENTION] deleted=${deleted} (scheduled cleanup)`);
        }
      })
      .catch((err) => {
        console.warn("[MARKET_CANDLES][RETENTION] Scheduled cleanup failed (non-blocking):", err);
      });
  }, 24 * 60 * 60 * 1000); // 24 horas
  } else {
    console.log("[startup] NEXA_SAFE_PROFILE activo — candle retention/intervals omitidos");
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    res.status(status).json({ message });
    throw err;
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  const host = process.env.HOST || "0.0.0.0";
  httpServer.listen(
    {
      port,
      host,
      // Disable reusePort on Windows to avoid ENOTSUP errors
      reusePort: process.platform !== 'win32',
    },
    () => {
      log(`serving on port ${port}`);
      if (safeProfile) {
        console.log("[startup] NEXA_SAFE_PROFILE activo — AMA + durable reconciliation schedulers DESACTIVADOS");
      } else {
      // Start AMA scheduler after server is listening
      startAmaScheduler();
      // R6: Start durable reconciliation scheduler (async, non-blocking, observational).
      // Safe NOOP if migration 090 is not applied. Does NOT affect trading.
      startDurableReconciliationScheduler();
      }
    },
  );

  // Graceful shutdown — stop AMA scheduler cleanly
  function gracefulShutdown(signal: string) {
    console.log(`[shutdown] ${signal} received, stopping schedulers...`);
    stopAmaScheduler();
    // R6: Stop durable reconciliation scheduler cleanly.
    stopDurableReconciliationScheduler();
    // Stop SPOT Engine if running
    import("./services/spot/spotEngine").then(({ stopSpotEngine }) => {
      stopSpotEngine();
      console.log("[shutdown] SPOT Engine stopped");
    }).catch(() => {});
    httpServer.close(() => {
      console.log("[shutdown] HTTP server closed");
      process.exit(0);
    });
    // Force exit after 10s if close hangs
    setTimeout(() => process.exit(1), 10_000);
  }
  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
})();
