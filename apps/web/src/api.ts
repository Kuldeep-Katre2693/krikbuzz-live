export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterSeconds?: number) {
    super(message);
  }
}

export async function api(path: string, options: RequestInit = {}): Promise<unknown> {
  const response = await fetch(path, { ...options, cache: 'no-store' });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const retryAfter = response.headers.get('Retry-After');
    throw new ApiError(response.status, typeof body?.error === 'string' ? body.error : 'Request failed',
      retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined);
  }
  return response.json();
}

export const matchPath = (id: string) => `/api/matches/${encodeURIComponent(id)}`;
export const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });
