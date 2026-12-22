import { z } from 'zod';
import { AiProviderError, type AiProvider } from './provider.ts';

const completionSchema = z.object({
  choices: z.tuple([z.object({
    finish_reason: z.literal('stop'),
    message: z.object({ content: z.string().min(1) }),
  })]),
  usage: z.object({ prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative() }).optional(),
});

function numberHeader(headers: Headers, key: string) {
  const value = headers.get(key);
  return value !== null && /^\d+$/.test(value) ? Number(value) : undefined;
}

function durationMs(value: string | null) {
  if (!value || !/^(?:\d+(?:\.\d+)?(?:ms|d|h|m|s))+$/.test(value)) return undefined;
  const units = { d: 86400_000, h: 3600_000, m: 60_000, s: 1000, ms: 1 };
  return [...value.matchAll(/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g)]
    .reduce((total, [, amount, unit]) => total + Number(amount) * units[unit as keyof typeof units], 0);
}

export function groqLimits(headers: Headers, now = Date.now()) {
  const retryAfter = headers.get('retry-after');
  const retryMs = retryAfter !== null && /^\d+(?:\.\d+)?$/.test(retryAfter)
    ? Number(retryAfter) * 1000 : retryAfter ? Math.max(0, Date.parse(retryAfter) - now) || undefined : undefined;
  const remainingRequests = numberHeader(headers, 'x-ratelimit-remaining-requests');
  const remainingTokens = numberHeader(headers, 'x-ratelimit-remaining-tokens');
  const requestResetMs = durationMs(headers.get('x-ratelimit-reset-requests'));
  const tokenResetMs = durationMs(headers.get('x-ratelimit-reset-tokens'));
  return {
    requestsPerDay: numberHeader(headers, 'x-ratelimit-limit-requests'), remainingRequests, requestResetMs,
    tokensPerMinute: numberHeader(headers, 'x-ratelimit-limit-tokens'), remainingTokens, tokenResetMs,
    retryMs: Math.max(retryMs ?? 0, remainingRequests === 0 ? requestResetMs ?? 0 : 0,
      remainingTokens === 0 ? tokenResetMs ?? 0 : 0) || undefined,
  };
}

export interface GroqObservation {
  model: string;
  task: string;
  status: number;
  latencyMs: number;
  limits: ReturnType<typeof groqLimits>;
  usage?: { prompt_tokens: number; completion_tokens: number };
}

export function createGroqProvider({
  apiKey, timeoutMs, fetchImpl = fetch, observe,
}: { apiKey?: string; timeoutMs: number; fetchImpl?: typeof fetch; observe?: (result: GroqObservation) => void }): AiProvider {
  return {
    async completeJson({ model, system, input, schemaName, schema }) {
      if (!apiKey) throw new AiProviderError('configuration');
      const signal = AbortSignal.timeout(timeoutMs);
      const started = performance.now();
      try {
        const response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            model,
            messages: [{ role: 'system', content: system }, { role: 'user', content: input }],
            max_completion_tokens: 512,
            ...(model.startsWith('openai/gpt-oss-') && { reasoning_effort: 'low' }),
            response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
          }),
        });
        const limits = groqLimits(response.headers);
        const measurement = { task: schemaName, model, status: response.status, limits };
        if (!response.ok) {
          observe?.({ ...measurement, latencyMs: performance.now() - started });
          await response.body?.cancel().catch(() => undefined);
          throw new AiProviderError('http', response.status, limits.retryMs);
        }
        const envelope = completionSchema.safeParse(await response.json());
        observe?.({ ...measurement, latencyMs: performance.now() - started, usage: envelope.data?.usage });
        if (!envelope.success) throw new AiProviderError('invalid_output');
        return JSON.parse(envelope.data.choices[0].message.content) as unknown;
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        if (signal.aborted) throw new AiProviderError('timeout');
        if (error instanceof SyntaxError) throw new AiProviderError('invalid_output');
        throw new AiProviderError('network');
      }
    },
  };
}
