import express from "express";

const app = express();

const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean),
);
const dsn = new URL(process.env.SENTRY_DSN);
const projectPath = dsn.pathname.replace(/\/$/, "");
const projectSeparator = projectPath.lastIndexOf("/");
const projectId = projectPath.slice(projectSeparator + 1);
const basePath = projectPath.slice(0, projectSeparator);

if (dsn.protocol !== "https:" || !dsn.username || !/^\d+$/.test(projectId) || !allowedOrigins.size) {
  throw new Error("Set a valid HTTPS SENTRY_DSN and ALLOWED_ORIGINS");
}

const upstream = new URL(`${basePath}/api/${projectId}/envelope/`, dsn.origin);
upstream.searchParams.set("sentry_key", decodeURIComponent(dsn.username));

app.get("/health", (_req, res) => res.sendStatus(204));

app.use("/envelope", (req, res, next) => {
  const origin = req.get("Origin");
  if (!allowedOrigins.has(origin)) return res.sendStatus(403);

  res.vary("Origin");
  res.set("Access-Control-Allow-Origin", origin);
  res.set("Access-Control-Expose-Headers", "Retry-After, X-Sentry-Rate-Limits");

  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    return res.sendStatus(204);
  }

  next();
});

app.post("/envelope", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.sendStatus(400);

  try {
    const response = await fetch(upstream, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: req.body,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });

    for (const header of ["Retry-After", "X-Sentry-Rate-Limits"]) {
      const value = response.headers.get(header);
      if (value) res.set(header, value);
    }

    await response.body?.cancel();
    return res.status(response.status).end();
  } catch {
    return res.sendStatus(502);
  }
});

app.listen(Number(process.env.PORT ?? 10000), "0.0.0.0");