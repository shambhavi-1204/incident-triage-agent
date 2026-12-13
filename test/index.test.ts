import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { Env } from "../src/incident-do";

const call = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://worker${path}`, init), env as unknown as Env);

describe("Worker routes: bad input is a 4xx, never a 500", () => {
  // Regression (live e2e HTTP contract checks): JSON.parse threw an uncaught SyntaxError -> 500.
  it("POST /incidents/resolve with a body that isn't JSON returns 400", async () => {
    const res = await call("/incidents/resolve?subject=acme/route-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "request body is not valid JSON" });
  });

  it("POST /incidents/resolve with no open incident is still a 404", async () => {
    const res = await call("/incidents/resolve?subject=acme/route-test-empty", { method: "POST" });
    expect(res.status).toBe(404);
  });
});
