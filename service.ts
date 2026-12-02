export interface ServiceCallOptions {
  /** App name inside the atoms runtime. */
  version?: number;
  runtimeUrl?: string;
  token?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class ServiceCallError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ServiceCallError';
  }
}

/**
 * Calls another app through the atoms-runtime control plane.
 *
 * Generated apps run with only `fetch` permission to the runtime host and the
 * two environment variables below. They never get the control-plane admin
 * token, only a service token that can invoke app methods.
 */
export async function callService<T = unknown>(
  app: string,
  method: string,
  args?: unknown,
  options: ServiceCallOptions = {},
): Promise<T> {
  const runtimeUrl = options.runtimeUrl ??
    Deno.env.get('ATOMS_RUNTIME_URL');
  const token = options.token ??
    Deno.env.get('ATOMS_SERVICE_TOKEN');

  if (!runtimeUrl) {
    throw new Error('ATOMS_RUNTIME_URL is not set');
  }
  if (!token) {
    throw new Error('ATOMS_SERVICE_TOKEN is not set');
  }

  const fetchImpl = options.fetch ?? fetch;
  const url = `${runtimeUrl.replace(/\/+$/, '')}/rpc`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    body: JSON.stringify({
      service: 'runtime',
      method: 'invoke',
      args: {
        app,
        method,
        args,
        ...(options.version === undefined ? {} : { version: options.version }),
      },
    }),
  });

  const body = await response.json() as {
    ok?: boolean;
    result?: unknown;
    error?: { code?: string; message?: string; details?: unknown };
  };

  if (!body.ok) {
    throw new ServiceCallError(
      body.error?.code ?? 'internal',
      body.error?.message ?? `Service "${app}.${method}" failed`,
      body.error?.details,
    );
  }

  return body.result as T;
}

/** Small typed wrapper for one target app. */
export function serviceClient(
  app: string,
  defaults: ServiceCallOptions = {},
) {
  return {
    call<T = unknown>(
      method: string,
      args?: unknown,
      options: ServiceCallOptions = {},
    ): Promise<T> {
      return callService<T>(app, method, args, {
        ...defaults,
        ...options,
      });
    },
  };
}
