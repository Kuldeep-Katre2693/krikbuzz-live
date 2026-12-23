import { fixtureAiProvider } from './match-ai.ts';

const originalFetch = globalThis.fetch;
globalThis.fetch = async (source, init) => {
  const url = source instanceof Request ? source.url : String(source);
  if (url !== 'https://api.groq.com/openai/v1/chat/completions') return originalFetch(source, init);
  // This preload is used only by the local smoke runner and never contacts Groq.
  if (new Headers(init?.headers).get('Authorization') !== 'Bearer production-smoke-fixture') {
    throw new Error('Unexpected credentials in production smoke test');
  }
  const payload = JSON.parse(String(init?.body)) as {
    model: string; messages: [{ content: string }, { content: string }];
    response_format: { json_schema: { name: string; schema: Record<string, unknown> } };
  };
  const { name, schema } = payload.response_format.json_schema;
  const input = payload.messages[1].content;
  if (name === 'chat_moderation' && JSON.parse(input).text === 'Fixture provider offline') {
    return Response.json({ error: { message: 'Fixture-only provider detail' } }, { status: 503 });
  }
  const result = name === 'chat_moderation' && JSON.parse(input).text === 'Fixture blocked message'
    ? { allowed: false, category: 'harassment' }
    : await fixtureAiProvider.completeJson({ model: payload.model, schemaName: name, schema, input, system: payload.messages[0].content });
  return Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  });
};
