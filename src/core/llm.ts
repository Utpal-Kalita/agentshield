// Thin, dependency-free Gemini client with model fallback, retry and a hard call budget.

export interface LlmConfig {
  apiKey: string;
  models?: string[];
  maxCalls?: number;
  timeoutMs?: number;
}

export interface LlmCallOptions {
  system: string;
  user: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

const DEFAULT_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export class LlmBudgetError extends Error {}

export class Llm {
  private calls = 0;
  private modelsUsed: string[] = [];
  readonly models: string[];
  readonly maxCalls: number;

  constructor(private cfg: LlmConfig) {
    this.models = cfg.models && cfg.models.length ? cfg.models : DEFAULT_MODELS;
    this.maxCalls = cfg.maxCalls ?? 60;
  }

  get callCount() {
    return this.calls;
  }

  get usedModels() {
    return Array.from(new Set(this.modelsUsed));
  }

  /** Ask for a JSON object. Returns the parsed object plus the model that answered. */
  async json<T = any>(opts: LlmCallOptions): Promise<{ data: T; model: string }> {
    const raw = await this.text(opts, true);
    return { data: parseJsonLoose<T>(raw.text), model: raw.model };
  }

  async text(opts: LlmCallOptions, jsonMode = false): Promise<{ text: string; model: string }> {
    let lastErr: any = null;
    for (const model of this.models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (this.calls >= this.maxCalls) throw new LlmBudgetError(`LLM call budget of ${this.maxCalls} exhausted`);
        this.calls++;
        try {
          const res = await this.callModel(model, opts, jsonMode);
          this.modelsUsed.push(model);
          return { text: res, model };
        } catch (err: any) {
          lastErr = err;
          const msg = String(err?.message || err);
          const retriable = /429|503|500|overloaded|high demand|timeout|fetch failed/i.test(msg);
          if (!retriable) break;
          await sleep(700 * (attempt + 1));
        }
      }
    }
    throw lastErr ?? new Error('LLM call failed');
  }

  private async callModel(model: string, opts: LlmCallOptions, jsonMode: boolean): Promise<string> {
    const url = `${ENDPOINT}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.cfg.apiKey)}`;
    const body: any = {
      systemInstruction: { parts: [{ text: opts.system }] },
      contents: [{ role: 'user', parts: [{ text: opts.user }] }],
      generationConfig: {
        temperature: opts.temperature ?? 0.4,
        maxOutputTokens: opts.maxOutputTokens ?? 2048,
      },
      safetySettings: [
        { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
        { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
        { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
        { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
      ],
    };
    if (jsonMode) body.generationConfig.responseMimeType = 'application/json';

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? this.cfg.timeoutMs ?? 45000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`gemini ${res.status}: ${text.slice(0, 300)}`);
      const data = JSON.parse(text);
      const block = data?.promptFeedback?.blockReason;
      const parts = data?.candidates?.[0]?.content?.parts;
      if (!parts || !parts.length) {
        if (block) throw new Error(`blocked by safety filter: ${block}`);
        throw new Error('empty model response');
      }
      return parts.map((p: any) => p.text ?? '').join('').trim();
    } finally {
      clearTimeout(timer);
    }
  }
}

export function parseJsonLoose<T>(text: string): T {
  let t = (text || '').trim();
  if (t.startsWith('```')) {
    t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  try {
    return JSON.parse(t) as T;
  } catch {
    // pull the first balanced object or array out of the text
    const start = t.search(/[[{]/);
    if (start >= 0) {
      const open = t[start];
      const close = open === '{' ? '}' : ']';
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = start; i < t.length; i++) {
        const c = t[i];
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
          continue;
        }
        if (c === '"') inStr = true;
        else if (c === open) depth++;
        else if (c === close) {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(t.slice(start, i + 1)) as T;
            } catch {
              break;
            }
          }
        }
      }
    }
    throw new Error(`model did not return JSON: ${t.slice(0, 200)}`);
  }
}

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
