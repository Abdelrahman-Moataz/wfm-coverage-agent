import assert from "node:assert/strict";
import { askModel, PROVIDERS } from "../js/providers.js";

// Stub fetch to check the request shape each provider gets and how replies parse.
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} });
  const u = String(url);
  if (u.includes("generativelanguage") && u.includes(":generateContent")) {
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"thought":"ok","tool":"answer","args":{"message":"hi"}}' }] } }] }), { status: 200 });
  }
  if (u.includes("api.groq.com")) {
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"tool":"answer","args":{"message":"hi"}}' } }] }), { status: 200 });
  }
  if (u.includes("pollinations")) {
    return new Response(JSON.stringify({ choices: [{ message: { content: "{\"tool\":\"answer\",\"args\":{\"message\":\"hi\"}}" } }] }), { status: 200 });
  }
  return new Response("not found", { status: 404 });
};

const msgs = [{ role: "user", content: "hello" }];

const g = await askModel({ provider: "gemini", key: "k", model: "gemini-flash-latest", system: "sys", messages: msgs });
assert.ok(g.includes("answer"));
const gCall = calls.at(-1);
assert.ok(gCall.url.includes("gemini-flash-latest:generateContent"));
assert.ok(gCall.url.includes("key=k"));
assert.equal(gCall.body.systemInstruction.parts[0].text, "sys");
assert.equal(gCall.body.contents[0].role, "user");
assert.equal(gCall.body.generationConfig.responseMimeType, "application/json");

const q = await askModel({ provider: "groq", key: "k", model: "", system: "sys", messages: msgs });
assert.ok(q.includes("answer"));
const qCall = calls.at(-1);
assert.ok(qCall.url.endsWith("/openai/v1/chat/completions"));
assert.equal(qCall.headers.Authorization, "Bearer k");
assert.equal(qCall.body.messages[0].role, "system");
assert.equal(qCall.body.model, PROVIDERS.groq.defaultModel);

const p = await askModel({ provider: "pollinations", key: "", system: "sys", messages: msgs });
assert.ok(p.includes("answer"));

// A missing key is refused before any request goes out.
const before = calls.length;
await assert.rejects(() => askModel({ provider: "groq", key: "", system: "s", messages: msgs }), /needs an API key/);
assert.equal(calls.length, before);
// The no-model provider cannot be called.
await assert.rejects(() => askModel({ provider: "local", system: "s", messages: msgs }), /no model/);

console.log("provider tests passed");
