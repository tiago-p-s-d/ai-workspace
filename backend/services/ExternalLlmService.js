const PROVIDERS = {
  groq: {
    envKey: 'GROQ_API_KEY',
    modelsEnv: 'GROQ_MODELS',
    defaultModels: ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    modelsEndpoint: 'https://api.groq.com/openai/v1/models',
    label: 'Groq Free'
  },
  gemini: {
    envKey: 'GEMINI_API_KEY',
    modelsEnv: 'GEMINI_MODELS',
    defaultModels: ['gemini-3.1-flash-lite', 'gemini-flash-latest', 'gemini-3-flash-preview'],
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    modelsEndpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
    label: 'Gemini Free'
  },
  openrouter: {
    envKey: 'OPENROUTER_API_KEY',
    modelsEnv: 'OPENROUTER_MODELS',
    defaultModels: ['meta-llama/llama-3.3-70b-instruct:free'],
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    modelsEndpoint: 'https://openrouter.ai/api/v1/models',
    label: 'OpenRouter Free'
  }
};

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

class ExternalLlmService {
  constructor() {
    this.modelsCache = new Map();
  }

  parseExternalModel(modelName) {
    const raw = String(modelName || '').trim();
    const colonIdx = raw.indexOf(':');
    if (colonIdx <= 0) return null;

    const prefix = raw.slice(0, colonIdx).toLowerCase();
    const modelId = raw.slice(colonIdx + 1).trim();
    const config = PROVIDERS[prefix];
    if (!config || !modelId) return null;

    return { prefix, modelId, config };
  }

  async fetchProviderModels(prefix, cfg, apiKey) {
    const cached = this.modelsCache.get(prefix);
    if (cached && Date.now() - cached.ts < MODELS_CACHE_TTL_MS) {
      return cached.models;
    }

    try {
      const res = await fetch(cfg.modelsEndpoint, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return null;

      const data = await res.json();
      const rawList = Array.isArray(data?.data) ? data.data : [];
      let ids = rawList
        .map((m) => String(m.id || '').replace(/^models\//, '').trim())
        .filter(Boolean);

      if (prefix === 'gemini') {
        ids = ids.filter(
          (id) =>
            /gemini/i.test(id) &&
            !/embedding|imagen|veo|tts|aqa|-image|customtools|^gemini-2\.5-/i.test(id)
        );
      } else if (prefix === 'groq') {
        ids = ids.filter((id) => !/whisper|guard|tts|orpheus/i.test(id));
      } else if (prefix === 'openrouter') {
        ids = ids.filter((id) => id.endsWith(':free'));
      }

      const unique = Array.from(new Set(ids)).slice(0, 12);
      if (unique.length > 0) {
        this.modelsCache.set(prefix, { ts: Date.now(), models: unique });
        return unique;
      }
      return null;
    } catch {
      return null;
    }
  }

  async getAvailableExternalModels() {
    const models = [];
    for (const [prefix, cfg] of Object.entries(PROVIDERS)) {
      const apiKey = (process.env[cfg.envKey] || '').trim();
      if (!apiKey) continue;

      const envList = (process.env[cfg.modelsEnv] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const discovered = await this.fetchProviderModels(prefix, cfg, apiKey);
      let ids = discovered || (envList.length > 0 ? envList : cfg.defaultModels);

      // Se o usuário listou modelos explícitos no .env que existem na conta, prioriza-os
      if (discovered && envList.length > 0) {
        const validFromEnv = envList.filter((id) => discovered.includes(id));
        if (validFromEnv.length > 0) ids = validFromEnv;
      }

      for (const id of ids) {
        models.push({ name: `${prefix}:${id}`, size: cfg.label });
      }
    }
    return models;
  }

  async streamChat({ modelName, messages, temperature = 0.3, maxTokens = 2048, signal, onToken }) {
    const parsed = this.parseExternalModel(modelName);
    if (!parsed) throw new Error('EXTERNAL_MODEL_INVALID');

    const apiKey = (process.env[parsed.config.envKey] || '').trim();
    if (!apiKey) throw new Error('EXTERNAL_API_KEY_MISSING');

    const timeoutMs = Number(process.env.EXTERNAL_API_TIMEOUT_MS) || 120000;
    const effectiveMaxTokens =
      parsed.prefix === 'groq' ? Math.min(maxTokens, Number(process.env.GROQ_MAX_TOKENS) || 900) : maxTokens;
    const combinedSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);

    let response;
    try {
      response = await fetch(parsed.config.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        signal: combinedSignal,
        body: JSON.stringify({
          model: parsed.modelId,
          messages,
          stream: true,
          temperature,
          max_tokens: effectiveMaxTokens
        })
      });
    } catch (error) {
      if (signal && signal.aborted) {
        return { content: '', abortedByClient: true };
      }
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        throw new Error('OLLAMA_TIMEOUT');
      }
      throw new Error('EXTERNAL_API_UNAVAILABLE');
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.error(`External LLM (${parsed.prefix}) HTTP ${response.status}:`, errText);
      if (response.status === 401 || response.status === 403) {
        throw new Error('EXTERNAL_API_UNAUTHORIZED');
      }
      if (response.status === 404) {
        const err = new Error('EXTERNAL_API_MODEL_NOT_FOUND');
        err.detail = `Model "${parsed.modelId}" not available on ${parsed.prefix}.`;
        throw err;
      }
      if (response.status === 429) {
        throw new Error('EXTERNAL_API_RATE_LIMIT');
      }
      const err = new Error('EXTERNAL_API_BAD_RESPONSE');
      err.detail = `External API (${parsed.prefix}) returned HTTP ${response.status}.`;
      throw err;
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullContent = '';
    let abortedByClient = false;

    const processLine = (rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed || !trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') return;

      const json = JSON.parse(payload);
      const token = json?.choices?.[0]?.delta?.content;
      if (token) {
        fullContent += token;
        if (onToken) onToken(token);
      }
    };

    try {
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) processLine(line);
      }
      if (buffer.trim()) processLine(buffer);
    } catch (err) {
      if (signal && signal.aborted) {
        abortedByClient = true;
      } else if (err.name === 'TimeoutError') {
        throw new Error('OLLAMA_TIMEOUT');
      } else {
        throw err;
      }
    }

    return { content: fullContent, abortedByClient };
  }
}

module.exports = new ExternalLlmService();
