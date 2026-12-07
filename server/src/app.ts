import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { CircuitBreaker } from "./triage/circuitBreaker.js";
import { getPlacesCatalog } from "./knowledge/gazetteer.js";
import { createGeminiClient, parseModelChain, type LlmClient } from "./triage/llm.js";
import { TriageRequestSchema } from "./triage/schema.js";
import { triage, TriageCache } from "./triage/triageService.js";

export interface AppDependencies {
  llm?: LlmClient | null;
  circuitBreaker?: CircuitBreaker;
  cache?: TriageCache;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

function resolveLlm(deps?: AppDependencies): LlmClient | null {
  if (deps?.llm !== undefined) {
    return deps.llm;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const models = parseModelChain({
    GEMINI_MODELS: process.env.GEMINI_MODELS,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    GEMINI_FALLBACK_MODEL: process.env.GEMINI_FALLBACK_MODEL
  });

  if (apiKey && models.length > 0) {
    return createGeminiClient(apiKey, models, {
      thinking: process.env.GEMINI_THINKING
    });
  }

  return null;
}

export function createApp(deps?: AppDependencies): Express {
  const app = express();
  app.set("trust proxy", 1);

  const llm = resolveLlm(deps);
  const circuitBreaker = deps?.circuitBreaker ?? new CircuitBreaker();
  const cache = deps?.cache ?? new TriageCache();

  const triageLimiter = rateLimit({
    windowMs: deps?.rateLimitWindowMs ?? 60_000,
    limit: deps?.rateLimitMax ?? 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please wait a minute." }
  });

  const placesLimiter = rateLimit({
    windowMs: deps?.rateLimitWindowMs ?? 60_000,
    limit: deps?.rateLimitMax ?? 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please wait a minute." }
  });

  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", service: "crisissense" });
  });

  app.get("/api/places", placesLimiter, (_req, res) => {
    res.set("Cache-Control", "public, max-age=3600");
    res.json(getPlacesCatalog());
  });

  app.post(
    "/api/triage",
    triageLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = TriageRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          const details = parsed.error.issues.map((issue) => issue.message);
          res.status(400).json({ error: "Invalid request", details });
          return;
        }

        const { results, meta } = await triage(parsed.data.messages, llm, {
          circuitBreaker,
          cache,
          knownIncidents: parsed.data.knownIncidents
        });
        res.status(200).json({ results, meta });
      } catch (error) {
        next(error);
      }
    }
  );

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && "status" in err && err.status === 400) {
      res.status(400).json({ error: "Invalid request", details: ["Malformed JSON body"] });
      return;
    }

    res.status(500).json({ error: "Internal error" });
  });

  return app;
}
