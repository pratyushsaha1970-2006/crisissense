import express, { type Express, type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { createGeminiClient, type LlmClient } from "./triage/llm.js";
import { TriageRequestSchema } from "./triage/schema.js";
import { triage } from "./triage/triageService.js";

export interface AppDependencies {
  llm?: LlmClient | null;
}

function resolveLlm(deps?: AppDependencies): {
  llm: LlmClient | null;
  model: string;
  aiAvailable: boolean;
} {
  if (deps?.llm !== undefined) {
    if (deps.llm === null) {
      return { llm: null, model: "rule-based", aiAvailable: false };
    }
    const envModel = process.env.GEMINI_MODEL?.trim();
    return { llm: deps.llm, model: envModel || "gemini", aiAvailable: true };
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim();
  const fallbackModel = process.env.GEMINI_FALLBACK_MODEL?.trim() || undefined;
  if (apiKey && model) {
    return {
      llm: createGeminiClient(apiKey, model, { fallbackModel }),
      model,
      aiAvailable: true
    };
  }

  return { llm: null, model: "rule-based", aiAvailable: false };
}

export function createApp(deps?: AppDependencies): Express {
  const app = express();
  const { llm, model, aiAvailable } = resolveLlm(deps);

  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", service: "crisissense" });
  });

  app.post("/api/triage", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = TriageRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => issue.message);
        res.status(400).json({ error: "Invalid request", details });
        return;
      }

      const results = await triage(parsed.data.messages, llm);
      res.status(200).json({
        results,
        meta: {
          promptVersion: "extractor.v1",
          model,
          aiAvailable
        }
      });
    } catch (error) {
      next(error);
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && "status" in err && err.status === 400) {
      res.status(400).json({ error: "Invalid request", details: ["Malformed JSON body"] });
      return;
    }

    res.status(500).json({ error: "Internal error" });
  });

  return app;
}
