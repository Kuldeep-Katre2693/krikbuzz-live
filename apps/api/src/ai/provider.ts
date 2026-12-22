export interface StructuredCompletion {
  model: string;
  system: string;
  input: string;
  schemaName: string;
  schema: Record<string, unknown>;
  priority?: 'interactive' | 'background';
}

export interface AiProvider {
  completeJson(request: StructuredCompletion): Promise<unknown>;
}

export class AiProviderError extends Error {
  readonly kind: 'configuration' | 'timeout' | 'network' | 'http' | 'invalid_output' | 'capacity';
  readonly status?: number;
  readonly retryMs?: number;

  constructor(kind: AiProviderError['kind'], status?: number, retryMs?: number) {
    super('AI provider request failed');
    this.kind = kind;
    this.status = status;
    this.retryMs = retryMs;
  }
}
