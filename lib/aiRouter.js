// lib/aiRouter.js
// ============================================================
//  موجّه الذكاء الاصطناعي: يمرّ كل طلب عبر Cloudflare AI Gateway،
//  وعند أي خطأ أو ضغط أو انتهاء حد ينتقل تلقائياً للمزوّد التالي:
//  Gemini ← Groq ← Mistral ← OpenRouter ← Cohere
//  (ملف مساعد فقط، ليس دالة سيرفر، فلا يزيد عدد دوال Vercel)
//
//  المفاتيح تُقرأ من متغيرات البيئة في السيرفر فقط ولا تصل للمتصفح أبداً:
//    CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_GATEWAY_NAME, CLOUDFLARE_GATEWAY_TOKEN
//    GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, MISTRAL_API_KEY, COHERE_API_KEY
//  أي مزوّد مفتاحه غير موجود يُتجاهل تلقائياً.
//  إذا لم تُضبط متغيرات Cloudflare يتصل بالمزوّدين مباشرة (حتى لا تتوقف الخدمة).
// ============================================================

const REQUEST_TIMEOUT_MS = 12000;      // أقصى مدة لمحاولة واحدة
const MIN_REMAINING_MS = 2500;         // لا نبدأ محاولة جديدة إذا بقي أقل من هذا
const QUOTA_COOLDOWN_MS = 60 * 1000;   // نتجاوز مزوّداً/نموذجاً وصل حدّه لمدة دقيقة
const AUTH_COOLDOWN_MS = 5 * 60 * 1000; // نتجاوز مزوّداً مفتاحه مرفوض لمدة 5 دقائق

const env = (name) => String(process.env[name] || '').trim();

const listFromEnv = (name, fallback) => {
  const v = env(name).split(',').map((s) => s.trim()).filter(Boolean);
  return v.length ? v : fallback;
};

/* ---------- عنوان Cloudflare AI Gateway ---------- */
const gatewayBase = () => {
  const id = env('CLOUDFLARE_ACCOUNT_ID');
  const name = env('CLOUDFLARE_GATEWAY_NAME');
  return id && name ? `https://gateway.ai.cloudflare.com/v1/${id}/${name}` : '';
};

// عنوان المزوّد: عبر البوابة إن وُجدت، وإلا مباشرة
const providerUrl = (gatewaySegment, directBase, path) => {
  const gw = gatewayBase();
  return (gw ? `${gw}/${gatewaySegment}` : directBase) + path;
};

const gatewayHeaders = () => {
  const token = env('CLOUDFLARE_GATEWAY_TOKEN');
  return gatewayBase() && token ? { 'cf-aig-authorization': `Bearer ${token}` } : {};
};

/* ---------- أخطاء ---------- */
export const isQuotaError = (err) => {
  const status = Number(err?.status);
  const msg = String(err?.message || '');
  return status === 429 || /429|quota|RESOURCE_EXHAUSTED|rate.?limit/i.test(msg);
};

const isAuthError = (err) => {
  const status = Number(err?.status);
  const msg = String(err?.message || '');
  return status === 401 || status === 403 || /API_KEY_INVALID|API key not valid|invalid api key|unauthorized/i.test(msg);
};

/* ---------- طلب HTTP موحّد ---------- */
const post = async (url, headers, body, signal) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...gatewayHeaders(), ...headers },
    body: JSON.stringify(body),
    signal,
  });
  const raw = await res.text();
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}: ${raw.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON from provider');
  }
};

/* ---------- المزوّدون ---------- */
// الرسائل الداخلية بالشكل: { role: 'user' | 'model', text }

const callGemini = async ({ apiKey, model, system, messages, temperature, jsonMode, signal }) => {
  const url = providerUrl(
    'google-ai-studio',
    'https://generativelanguage.googleapis.com',
    `/v1beta/models/${encodeURIComponent(model)}:generateContent`
  );
  const generationConfig = { temperature };
  if (jsonMode) generationConfig.responseMimeType = 'application/json';
  const data = await post(
    url,
    { 'x-goog-api-key': apiKey },
    {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'model' ? 'model' : 'user', parts: [{ text: m.text }] })),
      generationConfig,
    },
    signal
  );
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts.filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
};

const toChatMessages = (system, messages) => [
  { role: 'system', content: system },
  ...messages.map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text })),
];

// Groq / Mistral / OpenRouter كلهم بصيغة OpenAI المتوافقة
const makeOpenAiCompat = (buildUrl, supportsJsonMode) =>
  async ({ apiKey, model, system, messages, temperature, jsonMode, signal }) => {
    const body = { model, messages: toChatMessages(system, messages), temperature };
    if (jsonMode && supportsJsonMode) body.response_format = { type: 'json_object' };
    const data = await post(buildUrl(), { Authorization: `Bearer ${apiKey}` }, body, signal);
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content.trim() : '';
  };

const callCohere = async ({ apiKey, model, system, messages, temperature, jsonMode, signal }) => {
  const url = providerUrl('cohere', 'https://api.cohere.com', '/v2/chat');
  const body = { model, messages: toChatMessages(system, messages), temperature };
  if (jsonMode) body.response_format = { type: 'json_object' };
  const data = await post(url, { Authorization: `Bearer ${apiKey}` }, body, signal);
  const content = data?.message?.content;
  if (Array.isArray(content)) {
    return content.filter((c) => c && c.type === 'text').map((c) => c.text || '').join('').trim();
  }
  return typeof content === 'string' ? content.trim() : '';
};

// الترتيب هو ترتيب التحويل التلقائي.
// skipOnQuota: عند الضغط على مزوّد (حدّ الحساب) نتجاوز بقية نماذجه فوراً.
// Gemini له حدّ مستقل لكل نموذج، فنجرّب نماذجه كلها.
// يمكن تغيير النماذج بدون تعديل الكود عبر متغيرات: GEMINI_MODELS, GROQ_MODELS, ... (مفصولة بفاصلة)
const PROVIDERS = [
  {
    id: 'gemini',
    keyEnv: 'GEMINI_API_KEY',
    skipOnQuota: false,
    models: () => listFromEnv('GEMINI_MODELS', [
      'gemini-3.8-flash',
      'gemini-4-hydrogen',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3-flash-preview',
      'gemini-2.5-flash-lite',
      'gemma-4-31b-it',
      'gemma-4-26b-a4b-it',
    ]),
    call: callGemini,
  },
  {
    id: 'groq',
    keyEnv: 'GROQ_API_KEY',
    skipOnQuota: true,
    models: () => listFromEnv('GROQ_MODELS', ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']),
    call: makeOpenAiCompat(() => providerUrl('groq', 'https://api.groq.com/openai/v1', '/chat/completions'), true),
  },
  {
    id: 'mistral',
    keyEnv: 'MISTRAL_API_KEY',
    skipOnQuota: true,
    models: () => listFromEnv('MISTRAL_MODELS', ['mistral-small-latest']),
    call: makeOpenAiCompat(() => providerUrl('mistral', 'https://api.mistral.ai', '/v1/chat/completions'), true),
  },
  {
    id: 'openrouter',
    keyEnv: 'OPENROUTER_API_KEY',
    skipOnQuota: true,
    models: () => listFromEnv('OPENROUTER_MODELS', [
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemma-3-27b-it:free',
    ]),
    call: makeOpenAiCompat(() => providerUrl('openrouter', 'https://openrouter.ai/api/v1', '/chat/completions'), false),
  },
  {
    id: 'cohere',
    keyEnv: 'COHERE_API_KEY',
    skipOnQuota: true,
    models: () => listFromEnv('COHERE_MODELS', ['command-a-03-2025', 'command-r7b-12-2024']),
    call: callCohere,
  },
];

const configuredProviders = () => PROVIDERS.filter((p) => env(p.keyEnv));

export const hasAnyProvider = () => configuredProviders().length > 0;

/* ---------- فترات التبريد (في ذاكرة النسخة الحالية فقط) ---------- */
const cooldowns = new Map();
const isCooling = (key) => (cooldowns.get(key) || 0) > Date.now();
const coolDown = (key, ms) => cooldowns.set(key, Date.now() + ms);

/**
 * يولّد رداً نصياً من أول مزوّد ينجح.
 * @param {object} opts
 *   system      نص تعليمات النظام
 *   messages    [{ role: 'user'|'model', text }]
 *   temperature الافتراضي 0.3
 *   json        true لطلب رد JSON
 *   budgetMs    الحد الأقصى للوقت الكلي
 *   accept      دالة اختيارية تفحص النص وترجع نتيجة (أو ترمي خطأ لنجرّب المزوّد التالي)
 * @returns {{ text, parsed, provider, model, label, attempts }}
 * عند فشل الجميع يرمي خطأ فيه status (429 إذا كان السبب الضغط، وإلا 503) و attempts
 */
export async function generateWithFallback({
  system,
  messages,
  temperature = 0.3,
  json = false,
  budgetMs = 45000,
  accept = null,
}) {
  const providers = configuredProviders();
  if (!providers.length) {
    const e = new Error('No AI provider configured');
    e.status = 500;
    e.code = 'not-configured';
    e.attempts = 0;
    throw e;
  }

  const startedAt = Date.now();
  let attempts = 0;
  let lastError = null;
  let sawQuota = false;
  let sawNonQuota = false;

  outer:
  for (const p of providers) {
    if (isCooling(p.id)) continue;
    const apiKey = env(p.keyEnv);

    for (const model of p.models()) {
      const remaining = budgetMs - (Date.now() - startedAt);
      if (remaining < MIN_REMAINING_MS) break outer;
      if (!p.skipOnQuota && isCooling(`${p.id}:${model}`)) continue;
      if (isCooling(p.id)) break;

      attempts++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(REQUEST_TIMEOUT_MS, remaining));
      try {
        const text = await p.call({
          apiKey, model, system, messages, temperature, jsonMode: json, signal: controller.signal,
        });
        if (!text) throw new Error(`Empty response from ${p.id}/${model}`);
        let parsed = null;
        if (accept) parsed = accept(text);
        return {
          text,
          parsed,
          provider: p.id,
          model,
          label: p.id === 'gemini' ? model : `${p.id}:${model}`,
          attempts,
        };
      } catch (err) {
        lastError = err;
        if (isAuthError(err)) {
          sawNonQuota = true;
          coolDown(p.id, AUTH_COOLDOWN_MS);
          console.warn(`[aiRouter] ${p.id} auth error, skipping provider`);
          break; // المفتاح مرفوض: لا فائدة من بقية نماذج هذا المزوّد
        }
        if (isQuotaError(err)) {
          sawQuota = true;
          if (p.skipOnQuota) {
            coolDown(p.id, QUOTA_COOLDOWN_MS);
            break;
          }
          coolDown(`${p.id}:${model}`, QUOTA_COOLDOWN_MS);
        } else {
          sawNonQuota = true;
          console.warn(`[aiRouter] ${p.id}/${model} failed:`, String(err?.message || err).slice(0, 200));
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }

  const e = new Error(lastError ? String(lastError.message || lastError) : 'All AI providers failed');
  e.status = sawQuota && !sawNonQuota ? 429 : 503;
  e.attempts = attempts;
  throw e;
}
