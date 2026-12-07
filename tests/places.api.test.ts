import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/src/app.js";

describe("GET /api/places", () => {
  it("returns 12 gazetteer places with no extra fields, Purba Medinipur bounds, and Cache-Control", async () => {
    const app = createApp({ llm: null });
    const response = await request(app).get("/api/places");

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("public, max-age=3600");
    expect(typeof response.body.version).toBe("string");
    expect(Array.isArray(response.body.places)).toBe(true);
    expect(response.body.places).toHaveLength(12);

    for (const place of response.body.places as Array<Record<string, unknown>>) {
      expect(Object.keys(place).sort()).toEqual(["key", "lat", "lng", "name"]);
      expect(typeof place.key).toBe("string");
      expect(typeof place.name).toBe("string");
      expect(typeof place.lat).toBe("number");
      expect(typeof place.lng).toBe("number");
      expect(place.lat as number).toBeGreaterThanOrEqual(21.5);
      expect(place.lat as number).toBeLessThanOrEqual(22.6);
      expect(place.lng as number).toBeGreaterThanOrEqual(87.4);
      expect(place.lng as number).toBeLessThanOrEqual(88.2);
    }
  });

  it("applies rate limiting like /api/triage", async () => {
    const app = createApp({ llm: null, rateLimitMax: 2, rateLimitWindowMs: 60_000 });
    expect((await request(app).get("/api/places")).status).toBe(200);
    expect((await request(app).get("/api/places")).status).toBe(200);
    const blocked = await request(app).get("/api/places");
    expect(blocked.status).toBe(429);
  });
});
