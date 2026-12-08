#!/usr/bin/env node
// Sends a Freebuff instant setup request signed with Superlog's test key, so
// the endpoint can be tried end to end without Freebuff. The endpoint accepts
// these only when FREEBUFF_TEST_PUBLIC_KEY and FREEBUFF_TEST_EMAIL_DOMAINS are
// set, and only for emails at those domains.
//
//   node scripts/freebuff-test-setup.mjs keygen
//     Prints a new key pair. FREEBUFF_TEST_PUBLIC_KEY goes in the control
//     plane's environment; keep FREEBUFF_TEST_PRIVATE_KEY out of it.
//
//   FREEBUFF_TEST_PRIVATE_KEY='<jwk>' node scripts/freebuff-test-setup.mjs send \
//     --email you+fb1@superlog.sh [--subject run-1] [--url <endpoint>] \
//     [--replay] [--ingest-key]
//     Signs an assertion and posts it. The subject defaults to the email, so
//     the same email reuses its workspace; pass another to test a second
//     Freebuff developer. --replay sends the same assertion again, which must
//     be refused. --ingest-key uses the returned API key to create an ingest
//     key, as setup.md tells the run to.

import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { parseArgs } from "node:util";

const testIssuer = "https://superlog.sh/freebuff-instant-setup-test";
const subjectPrefix = "superlog-test:";
const defaultUrl = "https://superlog.sh/api/freebuff/instant-setup";

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function keygen() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = `superlog-test-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  const common = { alg: "RS256", kid, use: "sig" };
  console.log(`FREEBUFF_TEST_PUBLIC_KEY='${JSON.stringify({ ...publicKey.export({ format: "jwk" }), ...common })}'`);
  console.log(`FREEBUFF_TEST_PRIVATE_KEY='${JSON.stringify({ ...privateKey.export({ format: "jwk" }), ...common })}'`);
}

function assertion({ email, kid, privateKey, subject, url }) {
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "RS256", kid, typ: "freebuff-instant-setup+jwt" });
  const payload = encode({
    aud: url,
    email,
    email_verified: true,
    exp: now + 300,
    freebuff_campaign_id: "superlog-test",
    freebuff_purpose: "instant_setup",
    iat: now,
    iss: testIssuer,
    jti: randomUUID(),
    sub: subject,
  });
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

async function post(url, body, headers = {}) {
  const started = Date.now();
  const response = await fetch(url, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { body: json, ms: Date.now() - started, status: response.status };
}

async function send(values) {
  const raw = process.env.FREEBUFF_TEST_PRIVATE_KEY?.trim();
  if (!raw) throw new Error("Set FREEBUFF_TEST_PRIVATE_KEY to the private JWK from keygen.");
  const jwk = JSON.parse(raw);
  if (!jwk.kid) throw new Error("The private JWK has no kid.");
  if (!values.email) throw new Error("Pass --email.");
  const url = values.url ?? defaultUrl;
  const email = values.email.trim().toLowerCase();
  const subject = `${subjectPrefix}${values.subject ?? email}`;
  const token = assertion({ email, kid: jwk.kid, privateKey: createPrivateKey({ format: "jwk", key: jwk }), subject, url });

  console.log(`POST ${url}\n  email ${email}\n  subject ${subject}`);
  const first = await post(url, { assertion: token });
  console.log(`-> ${first.status} in ${first.ms} ms`, first.body);
  if (first.status !== 200) process.exitCode = 1;

  if (values.replay) {
    const again = await post(url, { assertion: token });
    console.log(`replay -> ${again.status}`, again.body, again.status === 409 ? "(refused, as expected)" : "(expected 409)");
    if (again.status !== 409) process.exitCode = 1;
  }

  if (values["ingest-key"]) {
    if (first.status !== 200) {
      console.log("Skipped the ingest key: setup did not return an API key.");
      return;
    }
    const ingestUrl = new URL("/api/v1/ingest-keys", url).toString();
    const created = await post(ingestUrl, { name: "freebuff test" }, { authorization: `Bearer ${first.body.api_key}` });
    console.log(`POST ${ingestUrl}\n-> ${created.status}`, JSON.stringify(created.body, null, 2));
    if (created.status < 200 || created.status >= 300) process.exitCode = 1;
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    email: { type: "string" },
    "ingest-key": { type: "boolean" },
    replay: { type: "boolean" },
    subject: { type: "string" },
    url: { type: "string" },
  },
});

try {
  if (positionals[0] === "keygen") keygen();
  else if (positionals[0] === "send") await send(values);
  else throw new Error("Usage: freebuff-test-setup.mjs keygen | send --email <email> [--subject <id>] [--url <url>] [--replay] [--ingest-key]");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
