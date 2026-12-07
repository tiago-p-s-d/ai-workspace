const DEFAULT_EMBED_MODEL = 'granite-embedding:278m';
const BATCH_SIZE = 16;
const REQUEST_TIMEOUT_MS = 30000;

/**
 * Cliente de embeddings locais via Ollama (/api/embed).
 * Vetores são normalizados em L2, então cosseno == produto escalar.
 */
class EmbeddingService {
  constructor() {
    this.missingModelWarned = false;
  }

  getModel() {
    return process.env.OLLAMA_EMBED_MODEL || DEFAULT_EMBED_MODEL;
  }

  getOllamaUrl() {
    return (process.env.OLLAMA_URL || 'http://ollama:11434').replace(/\/+$/, '');
  }

  normalizeL2(values) {
    const vec = Float32Array.from(values);
    let sum = 0;
    for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
    const norm = Math.sqrt(sum);
    if (norm === 0) return vec;
    for (let i = 0; i < vec.length; i++) vec[i] /= norm;
    return vec;
  }

  toBuffer(vec) {
    return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
  }

  fromBuffer(buf) {
    if (!buf || buf.length === 0 || buf.length % 4 !== 0) return null;
    // Copia para garantir alinhamento (Buffers vindos do MySQL podem ter byteOffset não múltiplo de 4)
    const copy = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return new Float32Array(copy);
  }

  cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot;
  }

  /**
   * Gera embeddings para uma lista de textos.
   * @returns {Promise<Float32Array[]|null>} null quando o modelo de embedding ainda não foi baixado
   *   (o RAG degrada para busca lexical). Lança EMBEDDING_UNAVAILABLE / EMBEDDING_FAILED em outras falhas.
   */
  async embedTexts(texts) {
    if (!Array.isArray(texts) || texts.length === 0) return [];

    const forcedCpu = process.env.OLLAMA_EMBED_NUM_GPU === '0';
    const vectors = [];

    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const result = await this.embedBatch(batch, forcedCpu);
      if (result === null) return null;
      vectors.push(...result);
    }

    return vectors;
  }

  async embedOne(text) {
    const result = await this.embedTexts([text]);
    return result && result[0] ? result[0] : null;
  }

  async embedBatch(batch, cpuOnly) {
    const first = await this.callOllama(batch, cpuOnly);

    if (first.status === 404) {
      if (!this.missingModelWarned) {
        this.missingModelWarned = true;
        console.warn(
          `[Embedding] Modelo "${this.getModel()}" não encontrado. Rode: docker exec -it ai-ollama ollama pull ${this.getModel()} (RAG usará apenas busca lexical até lá).`
        );
      }
      return null;
    }

    if (first.status >= 500 && !cpuOnly) {
      // Possível falta de VRAM: tenta de novo em CPU (0 MiB de VRAM)
      const retry = await this.callOllama(batch, true);
      if (retry.ok) return this.parseVectors(retry.data, batch.length);
      throw new Error('EMBEDDING_FAILED');
    }

    if (!first.ok) throw new Error('EMBEDDING_FAILED');
    return this.parseVectors(first.data, batch.length);
  }

  async callOllama(batch, cpuOnly) {
    const options = { num_ctx: 2048 };
    if (cpuOnly) options.num_gpu = 0;

    let response;
    try {
      response = await fetch(`${this.getOllamaUrl()}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          model: this.getModel(),
          input: batch,
          truncate: true,
          keep_alive: process.env.OLLAMA_KEEP_ALIVE || '10m',
          options
        })
      });
    } catch (error) {
      console.error('Error connecting to Ollama embeddings:', error.message);
      throw new Error('EMBEDDING_UNAVAILABLE');
    }

    if (!response.ok) {
      return { ok: false, status: response.status, data: null };
    }

    const data = await response.json().catch(() => null);
    return { ok: true, status: response.status, data };
  }

  parseVectors(data, expectedCount) {
    const embeddings = data && data.embeddings;
    if (!Array.isArray(embeddings) || embeddings.length !== expectedCount) {
      throw new Error('EMBEDDING_FAILED');
    }

    return embeddings.map((values) => {
      if (!Array.isArray(values) || values.length === 0 || !values.every(Number.isFinite)) {
        throw new Error('EMBEDDING_FAILED');
      }
      return this.normalizeL2(values);
    });
  }
}

module.exports = new EmbeddingService();
