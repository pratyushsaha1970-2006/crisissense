import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express from "express";
import { createApp } from "./app.js";

if (process.env.NODE_ENV !== "production") {
  dotenv.config();
}

// Read GEMINI_API_KEY from process.env only; never log or expose to the client.
const geminiApiKey = process.env.GEMINI_API_KEY;
void geminiApiKey;

const app = createApp();

if (process.env.NODE_ENV === "production") {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const localDist = path.resolve(__dirname, "../client");
  const clientDistDir = fs.existsSync(path.join(localDist, "index.html"))
    ? localDist
    : path.resolve(process.cwd(), "dist/client");

  app.use(express.static(clientDistDir));
  app.get("/{*splat}", (req, res, next) => {
    if (req.path === "/api" || req.path.startsWith("/api/")) {
      return next();
    }
    res.sendFile(path.join(clientDistDir, "index.html"));
  });
}

const port = Number(process.env.PORT) || 8080;
const host = "0.0.0.0";

app.listen(port, host, () => {
  console.log(`CrisisSense server listening on http://${host}:${port}`);
});
