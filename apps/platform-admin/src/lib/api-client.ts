import { getPlatformAccessToken } from './auth';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

export interface PlatformRequestOptions extends RequestInit {
  token?: string;
}

export async function platformApiClient<T>(
  endpoint: string,
  options: PlatformRequestOptions = {},
): Promise<T> {
  const { token, headers, ...rest } = options;

  const defaultHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const sessionToken =
    token || (typeof window !== 'undefined' ? await getPlatformAccessToken() : null);

  if (sessionToken) {
    defaultHeaders['Authorization'] = `Bearer ${sessionToken}`;
  }

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const response = await fetch(`${API_URL}${cleanEndpoint}`, {
    headers: {
      ...defaultHeaders,
      ...(headers as Record<string, string>),
    },
    ...rest,
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const message = data?.message || 'Falha na requisição administrativa';
    const error = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & {
      status?: number;
      code?: string;
      data?: unknown;
    };
    error.status = response.status;
    error.code = data?.code;
    error.data = data;
    throw error;
  }

  return data as T;
}
