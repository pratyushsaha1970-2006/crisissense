import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/src/app.js";

describe("GET /api/health", () => {
  it("returns 200 with status ok and helmet security headers", async () => {
    const app = createApp();
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: "ok",
      service: "crisissense"
    });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });
});
