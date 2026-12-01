export async function localChat(system: string, data: unknown, format: object, signal: AbortSignal, budget: number) {
  const endpoint = new URL('/api/chat', process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434');
  const model = process.env.OLLAMA_MODEL || 'qwen2.5:3b';
  if (!['127.0.0.1', 'localhost', '[::1]', 'ollama', 'host.docker.internal'].includes(endpoint.hostname) ||
      !['http:', 'https:'].includes(endpoint.protocol) || /(?:-|:)cloud\b/i.test(model)) throw new Error('Use a local model');
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ model, stream: false, format, options: { temperature: 0, num_ctx: 8192, num_predict: budget },
      messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(data) }] }),
  });
  if (!response.ok) throw new Error('Model unavailable');
  const result = await response.json() as { message?: { content?: string } };
  return JSON.parse(result.message?.content || '');
}
