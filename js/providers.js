// Model providers. All calls happen in the browser, so every provider must
// send permissive CORS headers. Keys live in this browser's localStorage only.

const TIMEOUT_MS = 60000;

async function postJson(url, body, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`${res.status} ${text.slice(0, 300)}`);
      err.status = res.status;
      err.body = text;
      throw err;
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// ---------------------------------------------------------------- Gemini

export const GEMINI_DEFAULT_MODEL = "gemini-flash-latest";

// The key travels in a header, never in the URL: a URL ends up in the browser's
// history, in a proxy log, and in a Referer header. The header goes to Google and
// nowhere else.
const geminiHeaders = (key) => ({ "x-goog-api-key": key });

async function geminiModels(key) {
  const data = await getJson("https://generativelanguage.googleapis.com/v1beta/models", geminiHeaders(key));
  return (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => String(m.name).replace(/^models\//, ""));
}

async function geminiCall({ key, model, system, messages }) {
  const contents = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: { temperature: 0.2, maxOutputTokens: 3000, responseMimeType: "application/json" },
  };
  const url = (m) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
  let data;
  try {
    data = await postJson(url(model || GEMINI_DEFAULT_MODEL), body, geminiHeaders(key));
  } catch (err) {
    const busy = err.status === 503 || err.status === 429;
    if (!busy && err.status !== 404 && err.status !== 400) throw err;
    // Either the model name has moved on, or the model is refusing calls because it
    // is busy. Both are answered the same way: find another flash model and try it.
    let pick = null;
    try {
      const list = await geminiModels(key);
      pick = list.find((m) => /flash/i.test(m) && !/vision|thinking/.test(m) && m !== model) || list.find((m) => m !== model) || null;
    } catch {
      pick = null;
    }
    if (!pick) {
      const out = new Error(
        busy ? "the model is busy - the provider is refusing calls right now, not your key" : err.message,
      );
      out.status = err.status || 503;
      throw out;
    }
    try {
      data = await postJson(url(pick), body, geminiHeaders(key));
    } catch (second) {
      if (second.status === 503 || second.status === 429) {
        const out = new Error("the model is busy - the provider is refusing calls right now, not your key");
        out.status = second.status;
        throw out;
      }
      throw second;
    }
  }
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts.map((p) => p.text || "").join("");
  if (!text) {
    const reason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || "empty response";
    throw new Error(`Gemini returned nothing (${reason})`);
  }
  return text;
}

// ------------------------------------------------------------ Groq / OpenAI

export const GROQ_DEFAULT_MODEL = "llama-3.3-70b-versatile";

async function groqModels(key) {
  const data = await getJson("https://api.groq.com/openai/v1/models", { Authorization: `Bearer ${key}` });
  return (data.data || []).map((m) => m.id);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function retryAfterSeconds(body) {
  const m = String(body || "").match(/[Rr]etry after (\d+)\s*s/);
  return m ? Number(m[1]) : null;
}

async function openAiCompatible({ url, key, model, system, messages, extraHeaders = {}, discover, defaultModel }) {
  const body = {
    model: model || defaultModel,
    messages: [{ role: "system", content: system }, ...messages],
    temperature: 0.2,
    max_tokens: 3000,
    response_format: { type: "json_object" },
  };
  const headers = key ? { Authorization: `Bearer ${key}`, ...extraHeaders } : { ...extraHeaders };
  const send = async (b) => {
    const data = await postJson(url, b, headers);
    const text = data?.choices?.[0]?.message?.content || "";
    if (!text) throw new Error("empty response");
    return text;
  };
  try {
    return await send(body);
  } catch (err) {
    // Free public endpoints throttle hard. Wait out a short throttle once.
    if (err.status === 402 || err.status === 429) {
      const wait = retryAfterSeconds(err.body);
      if (wait != null && wait <= 70) {
        await sleep(wait * 1000 + 500);
        return await send(body);
      }
    }
    if (discover && (err.status === 404 || err.status === 400)) {
      const list = await discover(key);
      const pick =
        list.find((m) => /llama-3\.3/i.test(m)) ||
        list.find((m) => /llama/i.test(m)) ||
        list.find((m) => /gpt-oss|qwen|mixtral/i.test(m)) ||
        list[0];
      if (pick && pick !== body.model) {
        return await send({ ...body, model: pick });
      }
    }
    throw err;
  }
}

const groqCall = (opts) =>
  openAiCompatible({
    url: "https://api.groq.com/openai/v1/chat/completions",
    discover: groqModels,
    defaultModel: GROQ_DEFAULT_MODEL,
    ...opts,
  });

export const PROVIDERS = {
  gemini: {
    label: "Gemini",
    needsKey: true,
    hint: "Google AI Studio key. Free tier is enough.",
    call: geminiCall,
    defaultModel: GEMINI_DEFAULT_MODEL,
  },
  groq: {
    label: "Groq",
    needsKey: true,
    hint: "Groq console key. Free tier, very fast.",
    call: groqCall,
    defaultModel: GROQ_DEFAULT_MODEL,
  },
  local: {
    label: "No model (rule-based planner)",
    needsKey: false,
    hint: "Runs the same tool loop with a fixed planner. No network, no key, always works.",
    call: null,
    defaultModel: "",
  },
};

export async function askModel({ provider, key, model, system, messages }) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`unknown provider ${provider}`);
  if (!p.call) throw new Error("provider has no model");
  if (p.needsKey && !key) throw new Error(`${p.label} needs an API key`);
  return p.call({ key, model, system, messages });
}
