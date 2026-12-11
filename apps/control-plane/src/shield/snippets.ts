export type ShieldFramework = "hono" | "express" | "nextjs" | "fastapi" | "http";

export interface ShieldSnippetOptions {
  ingestEndpoint: string;
  secretKey?: string | null;
  keyPrefix?: string | null;
}

export interface ShieldSnippet {
  install: string | null;
  runtimeBadge: string;
  fileLabel: string;
  envLine: string;
  language: "ts" | "python" | "bash";
  code: string;
}

const DEFAULT_PUBLIC_ENDPOINT = "https://superlog.sh/api/shield/v1";

export function buildShieldSnippet(
  framework: ShieldFramework,
  options: ShieldSnippetOptions,
): ShieldSnippet {
  const endpoint = options.ingestEndpoint.replace(/\/+$/u, "");
  const isDefaultEndpoint = endpoint === DEFAULT_PUBLIC_ENDPOINT;
  const keySample =
    options.secretKey?.trim() ||
    (options.keyPrefix ? `${options.keyPrefix}••••••••••••` : "shk_live_your_key_here");
  const envLine = `SHIELD_KEY=${keySample}`;

  switch (framework) {
    case "hono": {
      const arg = isDefaultEndpoint
        ? `{ key: process.env.SHIELD_KEY }`
        : `{ key: process.env.SHIELD_KEY, endpoint: ${JSON.stringify(endpoint)} }`;
      return {
        install: "npm install @superlog/shield",
        runtimeBadge: "Node 18+ · Bun · Deno",
        fileLabel: "src/server.ts",
        envLine,
        language: "ts",
        code: `import { Hono } from "hono";
import { shield } from "@superlog/shield/hono";

const app = new Hono();
app.use("*", shield(${arg}));`,
      };
    }
    case "express": {
      const arg = isDefaultEndpoint
        ? `{ key: process.env.SHIELD_KEY }`
        : `{ key: process.env.SHIELD_KEY, endpoint: ${JSON.stringify(endpoint)} }`;
      return {
        install: "npm install @superlog/shield",
        runtimeBadge: "Node 18+",
        fileLabel: "src/server.ts",
        envLine,
        language: "ts",
        code: `import express from "express";
import { shield } from "@superlog/shield/express";

const app = express();
app.use(shield(${arg}));`,
      };
    }
    case "nextjs": {
      const arg = isDefaultEndpoint
        ? `{ key: process.env.SHIELD_KEY }`
        : `{ key: process.env.SHIELD_KEY, endpoint: ${JSON.stringify(endpoint)} }`;
      return {
        install: "npm install @superlog/shield",
        runtimeBadge: "Next.js 14+ · App Router",
        fileLabel: "app/api/users/route.ts",
        envLine,
        language: "ts",
        code: `import { shield } from "@superlog/shield/next";

const protect = shield(${arg});

// Wrap each App Router API route handler export with protect(...)
export const GET = protect(async (request: Request) => {
  return Response.json({ ok: true });
});`,
      };
    }
    case "fastapi": {
      const endpointArg = isDefaultEndpoint ? "" : `, endpoint=${JSON.stringify(endpoint)}`;
      return {
        install: "pip install superlog-shield",
        runtimeBadge: "Python 3.10+ · ASGI",
        fileLabel: "main.py",
        envLine,
        language: "python",
        code: `import os
from fastapi import FastAPI
from superlog_shield.fastapi import ShieldMiddleware

app = FastAPI()
app.add_middleware(ShieldMiddleware, key=os.environ["SHIELD_KEY"]${endpointArg})`,
      };
    }
    case "http": {
      return {
        install: null,
        runtimeBadge: "Any language · HTTPS",
        fileLabel: "POST /events",
        envLine,
        language: "bash",
        code: `curl -sS -X POST "${endpoint}/events" \\
  -H "Content-Type: application/json" \\
  -H "X-Shield-Key: $SHIELD_KEY" \\
  -d '{
    "cursor": 0,
    "host": "api.example.com",
    "events": [
      { "ip": "203.0.113.42", "method": "GET", "uri": "/api/me", "status": 200 }
    ]
  }'`,
      };
    }
  }
}

export function buildShieldAgentPrompt(options: ShieldSnippetOptions): string {
  const endpoint = options.ingestEndpoint.replace(/\/+$/u, "");
  const isDefaultEndpoint = endpoint === DEFAULT_PUBLIC_ENDPOINT;
  const keyText = options.secretKey?.trim() || "<paste SHIELD_KEY from Superlog Shield Setup>";
  const endpointNote = isDefaultEndpoint
    ? ""
    : `\nPass \`endpoint: "${endpoint}"\` (or \`endpoint="${endpoint}"\` in Python) in the Shield middleware config.`;

  return `Add Superlog Shield middleware to our backend API server so every HTTP request is scored for probing and abuse.

1. Detect our backend framework:
   - Hono: \`npm install @superlog/shield\` and mount \`import { shield } from "@superlog/shield/hono"; app.use("*", shield({ key: process.env.SHIELD_KEY }));\` before routes.
   - Express: \`npm install @superlog/shield\` and mount \`import { shield } from "@superlog/shield/express"; app.use(shield({ key: process.env.SHIELD_KEY }));\` before routes.
   - Next.js App Router: \`npm install @superlog/shield\` and wrap API route handlers in \`app/api/.../route.ts\` with \`const protect = shield({ key: process.env.SHIELD_KEY }); export const GET = protect(handler);\`.
   - FastAPI / Starlette: \`pip install superlog-shield\` and add \`app.add_middleware(ShieldMiddleware, key=os.environ["SHIELD_KEY"])\`.${endpointNote}
2. Set \`SHIELD_KEY=${keyText}\` in our local environment file (keep it gitignored) and send one request to verify telemetry reaches Shield.`;
}
