export type ShieldFramework = "hono" | "express" | "nextjs" | "fastapi" | "flask";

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

const DEFAULT_PUBLIC_ENDPOINT = "https://superlog.sh/api/shield/v2";

function shieldOptions(endpoint: string, isDefaultEndpoint: boolean): string {
  return isDefaultEndpoint
    ? `{ key: process.env.SHIELD_KEY! }`
    : `{ key: process.env.SHIELD_KEY!, endpoint: ${JSON.stringify(endpoint)} }`;
}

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
  const nodeOptions = shieldOptions(endpoint, isDefaultEndpoint);
  const pythonEndpoint = isDefaultEndpoint ? "" : `, endpoint=${JSON.stringify(endpoint)}`;

  switch (framework) {
    case "hono":
      return {
        install: "npm install @superlog/shield",
        runtimeBadge: "Node 20+ · Bun · Deno",
        fileLabel: "src/server.ts",
        envLine,
        language: "ts",
        code: `import { Hono } from "hono";
import { createShield } from "@superlog/shield/hono";

const shield = createShield(${nodeOptions});
const app = new Hono();

// Before your routes. Return who is signed in, or null.
app.use(shield.middleware({
  actor: (c) => {
    const user = c.get("user");
    return user ? { email: user.email, attributes: { id: user.id } } : null;
  },
}));`,
      };
    case "express":
      return {
        install: "npm install @superlog/shield",
        runtimeBadge: "Node 20+",
        fileLabel: "src/server.ts",
        envLine,
        language: "ts",
        code: `import express from "express";
import { createShield } from "@superlog/shield/express";

const shield = createShield(${nodeOptions});
const app = express();

// After your session and body parsers, before your routes.
app.use(shield.middleware({
  actor: (req) => (req.user ? { email: req.user.email, attributes: { id: req.user.id } } : null),
}));`,
      };
    case "nextjs":
      return {
        install: "npm install @superlog/shield",
        runtimeBadge: "Next.js 14+ · Edge middleware",
        fileLabel: "middleware.ts",
        envLine,
        language: "ts",
        code: `import { createShield } from "@superlog/shield/next";
// Your existing session lookup. It gets the incoming Request.
import { getSessionUser } from "./lib/auth";

const shield = createShield(${nodeOptions});

// Return who is signed in, or null.
export default shield.middleware({
  actor: async (request) => {
    const user = await getSessionUser(request);
    return user ? { email: user.email, attributes: { id: user.id } } : null;
  },
});

// Every route except Next's static files and images.
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };`,
      };
    case "fastapi":
      return {
        install: "pip install superlog-shield",
        runtimeBadge: "Python 3.9+ · ASGI",
        fileLabel: "main.py",
        envLine,
        language: "python",
        code: `import os
from fastapi import FastAPI
from superlog_shield.asgi import ShieldMiddleware

app = FastAPI()


def actor(scope):
    # Return who is signed in, or None. Starlette's AuthenticationMiddleware
    # sets scope["user"]; add it after Shield so it runs first.
    user = scope.get("user")
    if not getattr(user, "is_authenticated", False):
        return None
    return {"email": user.email, "attributes": {"id": user.id}}


app.add_middleware(ShieldMiddleware, key=os.environ["SHIELD_KEY"], actor=actor${pythonEndpoint})`,
      };
    case "flask":
      return {
        install: "pip install superlog-shield",
        runtimeBadge: "Python 3.9+ · WSGI",
        fileLabel: "app.py",
        envLine,
        language: "python",
        code: `import os
from flask import Flask, session
from superlog_shield.wsgi import ShieldMiddleware

app = Flask(__name__)


def actor(environ):
    # Return who is signed in, or None. Reads the user id your login code
    # stores in the Flask session.
    with app.request_context(environ):
        user_id = session.get("user_id")
    return {"attributes": {"id": user_id}} if user_id else None


app.wsgi_app = ShieldMiddleware(app.wsgi_app, key=os.environ["SHIELD_KEY"], actor=actor${pythonEndpoint})`,
      };
  }
}

export function buildShieldAgentPrompt(options: ShieldSnippetOptions): string {
  const endpoint = options.ingestEndpoint.replace(/\/+$/u, "");
  const isDefaultEndpoint = endpoint === DEFAULT_PUBLIC_ENDPOINT;
  const keyText = options.secretKey?.trim() || "<paste SHIELD_KEY from Superlog Shield Setup>";
  const endpointNote = isDefaultEndpoint
    ? ""
    : `\nPass \`endpoint: "${endpoint}"\` (or \`endpoint="${endpoint}"\` in Python) in the Shield options.`;

  return `Add Superlog Shield to our backend so it can block abusive traffic. Shield checks each request in memory and sends request events to Superlog in the background.

1. Detect our backend framework and add the middleware before our routes:
   - Hono: \`npm install @superlog/shield\`, then \`const shield = createShield({ key: process.env.SHIELD_KEY! })\` from \`@superlog/shield/hono\` and \`app.use(shield.middleware({ actor }))\`.
   - Express: \`npm install @superlog/shield\`, then \`createShield\` from \`@superlog/shield/express\` and \`app.use(shield.middleware({ actor }))\` after our session and body parsers.
   - Next.js: \`npm install @superlog/shield\`, then in \`middleware.ts\`: \`export default createShield({ key: process.env.SHIELD_KEY! }).middleware({ actor })\` from \`@superlog/shield/next\`. There the hook gets the incoming \`Request\`.
   - FastAPI / Starlette: \`pip install superlog-shield\`, then \`app.add_middleware(ShieldMiddleware, key=os.environ["SHIELD_KEY"], actor=actor)\` from \`superlog_shield.asgi\`.
   - Flask or other WSGI apps: \`pip install superlog-shield\`, then \`app.wsgi_app = ShieldMiddleware(app.wsgi_app, key=os.environ["SHIELD_KEY"], actor=actor)\` from \`superlog_shield.wsgi\`.
   - Django: \`pip install superlog-shield\`, add \`superlog_shield.django.ShieldMiddleware\` to MIDDLEWARE and set \`SUPERLOG_SHIELD = {"key": os.environ["SHIELD_KEY"], "actor": "<dotted path to the actor hook>"}\`.${endpointNote}
2. Write the \`actor\` hook: return \`{ email, attributes: { id } }\` for the signed-in user from our existing session or auth code, or null for anonymous requests. Don't add new auth logic.
3. Set \`SHIELD_KEY=${keyText}\` in our local environment file (keep it gitignored), start the app, and send one request to check that it still works.`;
}
