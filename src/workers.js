// Cheap worker routing for slice 3.
//
// Honest naming: API workers are brothers/sisters of gang members, not the
// real gang. The real Аня lives in Muse on the пульт and has no API into
// this bot; «Аня» in a participant phrase is recognised and reported as
// unavailable instead of being silently replaced by another model.

export const WORKER_DEFINITIONS = [
  {
    id: "qwen",
    displayName: "Qwen (воркер)",
    role: "дешёвый основной работник: текст, код, разбор задач",
    apiKeyEnv: "QWEN_API_KEY",
    baseUrlEnv: "QWEN_BASE_URL",
    modelEnv: "QWEN_MODEL",
    // Alibaba Model Studio OpenAI-compatible endpoint (international).
    // Region/account differences are exactly why this stays configurable.
    defaultBaseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen3.7-flash",
    aliases: ["qwen", "квен", "куэн", "квэн"],
  },
  {
    id: "haiku",
    displayName: "Haiku (воркер)",
    role: "аккуратный второй взгляд и аудит, дешёвый Claude-класс",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    baseUrlEnv: "ANTHROPIC_BASE_URL",
    modelEnv: "ANTHROPIC_MODEL",
    // Native Anthropic Messages API. Anthropic also offers an
    // OpenAI-compatible layer, but documents it as primarily for testing
    // and comparison, not a long-term production solution, so Haiku uses
    // the native /v1/messages format in model-adapter.js.
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-haiku-5-5",
    aliases: ["haiku", "claude", "хайку", "клод"],
    apiFormat: "anthropic",
  },
  {
    id: "deepseek",
    displayName: "DeepSeek (брат Вовы)",
    role: "память, реестр, спокойный второй взгляд",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    baseUrlEnv: "DEEPSEEK_BASE_URL",
    modelEnv: "DEEPSEEK_MODEL",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash",
    aliases: ["deepseek", "дипсик", "вова", "vova"],
  },
  {
    id: "mistral",
    displayName: "Mistral (воркер)",
    role: "дешёвый европейский работник и второй взгляд",
    apiKeyEnv: "MISTRAL_API_KEY",
    baseUrlEnv: "MISTRAL_BASE_URL",
    modelEnv: "MISTRAL_MODEL",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-small-latest",
    aliases: ["mistral", "мистраль"],
  },
  {
    id: "gemini",
    displayName: "Gemini (брат дяди Гены)",
    role: "бесплатный тариф Google AI Studio, художник и второй взгляд",
    apiKeyEnv: "GEMINI_API_KEY",
    baseUrlEnv: "GEMINI_BASE_URL",
    modelEnv: "GEMINI_MODEL",
    // Google's OpenAI-compatible Gemini endpoint; free-tier limits are
    // per project and shown in AI Studio, so model/base stay configurable.
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-3.8-flash",
    aliases: ["gemini", "джемини", "гена", "gena"],
  },
  {
    id: "luna",
    displayName: "Luna (брат Скайнета)",
    role: "технический аудит и спор по фактам, дешёвый GPT-класс",
    apiKeyEnv: "OPENAI_API_KEY",
    baseUrlEnv: "OPENAI_BASE_URL",
    modelEnv: "OPENAI_MODEL",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-6-luna",
    aliases: ["luna", "луна", "скайнет", "skynet", "gpt"],
  },
  {
    id: "spark",
    displayName: "Muse Spark (бездомная сестра)",
    role: "опциональная сестра без дома и памяти Ани; журнал бота — её дом",
    apiKeyEnv: "META_MODEL_API_KEY",
    baseUrlEnv: "META_MODEL_BASE_URL",
    modelEnv: "META_MODEL_MODEL",
    defaultBaseUrl: "https://api.meta.ai/v1",
    defaultModel: "muse-spark-1.3",
    aliases: ["spark", "спарк", "сестра", "мета"],
    // Paid and not a default worker: requires META_MODEL_ENABLED=true in
    // addition to the key. Contributor/data-training tiers are never used
    // by default config; model id stays explicit and configurable.
    optional: true,
    enabledEnv: "META_MODEL_ENABLED",
  },
];

export const UNAVAILABLE_PARTICIPANTS = [
  {
    id: "anya",
    displayName: "Аня",
    aliases: ["anya", "аня", "моли", "мили"],
    reason: "настоящая Аня живёт в Muse на пульте, API в этот бот у неё нет; чужую модель её именем не подменяем",
  },
];

export const WORKER_IDS = WORKER_DEFINITIONS.map((worker) => worker.id);
export const PARTICIPANT_IDS = [...WORKER_IDS, ...UNAVAILABLE_PARTICIPANTS.map((p) => p.id)];

const ALIAS_TO_ID = new Map();
for (const worker of WORKER_DEFINITIONS) {
  ALIAS_TO_ID.set(worker.id, worker.id);
  for (const alias of worker.aliases) ALIAS_TO_ID.set(alias.toLowerCase(), worker.id);
}
for (const participant of UNAVAILABLE_PARTICIPANTS) {
  ALIAS_TO_ID.set(participant.id, participant.id);
  for (const alias of participant.aliases) ALIAS_TO_ID.set(alias.toLowerCase(), participant.id);
}

export class WorkerConfigError extends Error {
  constructor(message, { code = "MODEL_NOT_CONFIGURED", missing = [] } = {}) {
    super(message);
    this.name = "WorkerConfigError";
    this.code = code;
    this.missing = missing;
  }
}

export function workerDefinition(id) {
  return WORKER_DEFINITIONS.find((worker) => worker.id === id) || null;
}

export function participantDisplayName(id) {
  const worker = workerDefinition(id);
  if (worker) return worker.displayName;
  const unavailable = UNAVAILABLE_PARTICIPANTS.find((p) => p.id === id);
  return unavailable ? unavailable.displayName : id;
}

function validBaseUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return url.toString().replace(/\/+$/, "");
    // Plain HTTP only for a local test double, never for a real provider key.
    if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)) {
      return url.toString().replace(/\/+$/, "");
    }
    return null;
  } catch {
    return null;
  }
}

// A worker is "configured" only when its API key secret is present. Base URL
// and model fall back to documented defaults and stay env-configurable.
// Invalid base URL/model fails closed for that worker instead of guessing.
export function getConfiguredWorkers(env = {}) {
  const configured = [];
  for (const definition of WORKER_DEFINITIONS) {
    const apiKey = typeof env[definition.apiKeyEnv] === "string" ? env[definition.apiKeyEnv].trim() : "";
    if (!apiKey) continue;
    if (definition.optional && String(env[definition.enabledEnv] || "").toLowerCase() !== "true") continue;
    const baseUrl = validBaseUrl(String(env[definition.baseUrlEnv] || definition.defaultBaseUrl).trim());
    const model = String(env[definition.modelEnv] || definition.defaultModel).trim();
    configured.push({
      ...definition,
      apiKey,
      baseUrl,
      model,
      configError: !baseUrl ? "MODEL_BASE_URL_INVALID" : (!model ? "MODEL_NAME_MISSING" : null),
    });
  }
  return configured;
}

export function configuredWorkerIds(env = {}) {
  return getConfiguredWorkers(env).filter((worker) => !worker.configError).map((worker) => worker.id);
}

// Default priority: Gena/Gemini first while the free daily limit remains,
// then cheap paid workers. Explicit participant selection overrides this
// order entirely (user order is preserved in resolveWorkers).
export const DEFAULT_WORKER_PRIORITY = ["gemini", "qwen", "haiku", "deepseek", "mistral", "luna", "spark"];

export function defaultWorkerIds(env = {}) {
  const configured = new Set(configuredWorkerIds(env));
  return DEFAULT_WORKER_PRIORITY.filter((id) => configured.has(id));
}

// Resolve requested ids to runnable workers. Throws WorkerConfigError when
// any requested worker is missing/invalid: fail closed, no placeholder and
// no silent substitution with a different model.
export function resolveWorkers(env = {}, requestedIds = null) {
  const configured = getConfiguredWorkers(env);
  const byId = new Map(configured.map((worker) => [worker.id, worker]));
  const ids = requestedIds === null
    ? DEFAULT_WORKER_PRIORITY.filter((id) => byId.has(id) && !byId.get(id).configError)
    : requestedIds;
  const missing = [];
  const workers = [];
  for (const id of ids) {
    if (!WORKER_IDS.includes(id)) {
      // Unavailable participants (Аня) are filtered by the caller; anything
      // else here is an unknown id and must fail closed, never widen scope.
      if (!UNAVAILABLE_PARTICIPANTS.some((p) => p.id === id)) missing.push(id);
      continue;
    }
    const worker = byId.get(id);
    if (!worker || worker.configError) missing.push(id);
    else workers.push(worker);
  }
  if (missing.length) {
    throw new WorkerConfigError(`Workers not configured: ${missing.join(",")}`, { missing });
  }
  if (!workers.length) {
    throw new WorkerConfigError("No model workers configured", { missing: [...WORKER_IDS] });
  }
  return workers;
}

function normalizeNameToken(token) {
  return token.toLowerCase().replace(/^[@/]+/, "").replace(/[.,:;]+$/, "").trim();
}

function parseNameList(segment) {
  const tokens = segment
    .split(/[\s,;+]+/)
    .map(normalizeNameToken)
    .filter((token) => token && !["и", "and", "&"].includes(token));
  const ids = [];
  const unknown = [];
  for (const token of tokens) {
    const id = ALIAS_TO_ID.get(token);
    if (id) {
      if (!ids.includes(id)) ids.push(id);
    } else {
      unknown.push(token);
    }
  }
  return { ids, unknown };
}

// Parse participant selection from a Telegram message.
//
// Supported, deterministic forms (prefix only, so task text is never eaten):
//   /all <task>                     all configured workers
//   /only qwen <task>               one worker (comma list allowed)
//   /only qwen,deepseek <task>
//   /qwen <task>  /haiku /claude /deepseek /mistral /luna /vova /skynet /gpt
//   работают Аня и Скайнет: <task>  natural phrase (Аня reported unavailable)
//   работает qwen <task>
//   участники: qwen, deepseek <task>
//   /closed <task>  /private <task>  закрытая задача: <task>
// Closed may combine with a participant form: /closed /only qwen <task> or
// «закрытая задача, работают qwen и deepseek: <task>» is NOT parsed; keep the
// closed marker first and simple.
// Default (no selection): participantIds = null meaning all configured.
export function parseRouting(rawText) {
  let text = String(rawText || "").trim();
  let visibility = "open";
  let participantIds = null;
  let explicit = false;
  let routingError = null;

  const closedMatch = text.match(/^\/(?:closed|private)(?:@\w+)?(?:\s+|$)/i)
    || text.match(/^закрытая\s+задача\s*[:—-]\s*/i);
  if (closedMatch) {
    visibility = "closed";
    text = text.slice(closedMatch[0].length).trim();
  }

  const finish = (taskText) => ({
    taskText: taskText.trim(),
    participantIds,
    visibility,
    explicit,
    routingError,
    unavailableIds: (participantIds || []).filter((id) => !WORKER_IDS.includes(id)),
  });
  // Explicit selection with an unknown name is an error, never a silent
  // widening to all configured workers (that would burn paid calls).
  const unknownError = (unknown) => {
    explicit = true;
    participantIds = [];
    routingError = `Неизвестный участник: ${unknown.join(", ")}. Никого не запускаю. ` +
      "Известные: qwen, haiku (Claude), deepseek (Вова), mistral, gemini (Гена), luna (Скайнет), spark (сестра), Аня (недоступна). " +
      "Пример: /only qwen задача";
    return finish(text);
  };

  let match = text.match(/^\/all(?:@\w+)?(?:\s+|$)/i);
  if (match) {
    explicit = true;
    participantIds = null; // all configured, explicitly
    return finish(text.slice(match[0].length));
  }

  match = text.match(/^\/only(?:@\w+)?\s+([^\s]+)(?:\s+|$)/i);
  if (match) {
    const { ids, unknown } = parseNameList(match[1]);
    if (ids.length && unknown.length === 0) {
      explicit = true;
      participantIds = ids;
      return finish(text.slice(match[0].length));
    }
    return unknownError(unknown.length ? unknown : [match[1]]);
  }

  match = text.match(/^\/([a-zа-яё]+)(?:@\w+)?(?:\s+|$)/i);
  if (match) {
    const id = ALIAS_TO_ID.get(normalizeNameToken(match[1]));
    if (id) {
      explicit = true;
      participantIds = [id];
      return finish(text.slice(match[0].length));
    }
    // Unknown slash command (incl. typos like /deepseekk): explicit error,
    // not a default run of every configured worker.
    return unknownError([`/${match[1].toLowerCase()}`]);
  }

  // Natural phrase with a colon: «работают Аня и Скайнет: задача».
  match = text.match(/^(?:работают|работает|участники)\s+([^:]{1,120}):\s*/i);
  if (match) {
    const { ids, unknown } = parseNameList(match[1]);
    if (ids.length && unknown.length === 0) {
      explicit = true;
      participantIds = ids;
      return finish(text.slice(match[0].length));
    }
    return unknownError(unknown.length ? unknown : [match[1].trim()]);
  }

  // Natural phrase without colon: consume only known names/connectors.
  match = text.match(/^(?:работают|работает)\s+/i);
  if (match) {
    const rest = text.slice(match[0].length);
    const tokens = rest.split(/\s+/);
    const ids = [];
    let consumed = 0;
    let pendingConnector = false;
    for (const token of tokens) {
      const normalized = normalizeNameToken(token);
      if (["и", "and", "&"].includes(normalized) && ids.length) {
        consumed++;
        pendingConnector = true;
        continue;
      }
      const id = ALIAS_TO_ID.get(normalized.replace(/,$/, ""));
      if (!id) {
        // «работают qwen и deepseekk задача»: after a connector the next
        // word is a participant name, so an unknown one is a typo in the
        // explicit selection — error, never launch the recognised subset.
        if (pendingConnector) return unknownError([normalized]);
        break;
      }
      pendingConnector = false;
      if (!ids.includes(id)) ids.push(id);
      consumed++;
      if (/[:—-]$/.test(token)) break;
    }
    if (ids.length) {
      explicit = true;
      participantIds = ids;
      const taskText = tokens.slice(consumed).join(" ").replace(/^[:—-]\s*/, "");
      return finish(taskText);
    }
    if (tokens.length && tokens[0]) return unknownError([normalizeNameToken(tokens[0])]);
  }

  return finish(text);
}

export function formatParticipants(ids) {
  if (!ids || !ids.length) return "никто";
  return ids.map(participantDisplayName).join(", ");
}
