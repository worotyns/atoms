import {
  SessionPayload,
  verifySession,
  VerifySessionOptions,
} from './session.ts';

export type RpcErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'unauthorized'
  | 'forbidden'
  | 'validation'
  | 'conflict'
  | 'internal';

export class RpcError extends Error {
  constructor(
    public readonly code: RpcErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export interface RpcContext {
  actor?: string;
  scopes: string[];
  requestId?: string;
}

export interface RpcMethod<I = unknown, O = unknown> {
  /** Human description used by generated HTTP/MCP docs. */
  description?: string;
  /** JSON Schema for the input, used by MCP tools. */
  schema?: Record<string, unknown>;
  /** Scopes required before the method is called. */
  scopes?: string[];
  /** Runtime validation/coercion. Throw to return a `validation` error. */
  input?: (value: unknown) => I | Promise<I>;
  /** Optional per-object permission check. */
  authorize?: (
    context: RpcContext,
    input: I,
  ) => void | Promise<void>;
  handle: (context: RpcContext, input: I) => O | Promise<O>;
}

export interface ServiceDefinition {
  name: string;
  description?: string;
  // deno-lint-ignore no-explicit-any
  methods: Record<string, RpcMethod<any, any>>;
}

export function defineService(
  definition: ServiceDefinition,
): ServiceDefinition {
  return definition;
}

export interface RpcRequest {
  id?: string;
  service: string;
  method: string;
  args?: unknown;
}

export interface RpcErrorBody {
  code: RpcErrorCode;
  message: string;
  details?: unknown;
}

export type RpcResponse =
  | { id?: string; ok: true; result: unknown }
  | { id?: string; ok: false; error: RpcErrorBody };

export interface RpcRouterOptions {
  /** Called for unexpected errors. Do not send raw stacks to clients. */
  onError?: (error: unknown, request: RpcRequest) => void;
}

export interface RpcRouter {
  (request: RpcRequest, context?: RpcContext): Promise<RpcResponse>;
}

/**
 * Pure dispatcher. It does not know about HTTP, cookies or WebSockets; feed it
 * a request and an already-authenticated context. HTTP/MCP adapters stay thin.
 */
export function createRpcRouter(
  services: ServiceDefinition[],
  options: RpcRouterOptions = {},
): RpcRouter {
  const registry = new Map(
    services.map((service) => [service.name, service]),
  );

  return async (request, context = { scopes: [] }) => {
    const id = request?.id;

    try {
      if (
        !request ||
        typeof request.service !== 'string' ||
        typeof request.method !== 'string'
      ) {
        throw new RpcError('bad_request', 'Expected { service, method }');
      }

      const service = registry.get(request.service);
      if (!service) {
        throw new RpcError(
          'not_found',
          `Unknown service "${request.service}"`,
        );
      }

      const method = service.methods[request.method];
      if (!method) {
        throw new RpcError(
          'not_found',
          `Unknown method "${request.service}.${request.method}"`,
        );
      }

      if (
        method.scopes?.some((scope) => !context.scopes.includes(scope))
      ) {
        throw new RpcError(
          'forbidden',
          `Missing scope for "${request.service}.${request.method}"`,
        );
      }

      let input: unknown = request.args;

      if (method.input) {
        try {
          input = await method.input(request.args);
        } catch (error) {
          throw new RpcError(
            'validation',
            error instanceof Error ? error.message : 'Invalid input',
          );
        }
      }

      if (method.authorize) {
        await method.authorize(
          { ...context, requestId: id },
          input,
        );
      }

      const result = await method.handle(
        { ...context, requestId: id },
        input,
      );

      return { id, ok: true, result };
    } catch (error) {
      const rpcError = error instanceof RpcError
        ? error
        : new RpcError('internal', 'Internal error');

      if (!(error instanceof RpcError)) {
        options.onError?.(error, request);
      }

      return {
        id,
        ok: false,
        error: {
          code: rpcError.code,
          message: rpcError.message,
          ...(rpcError.details === undefined
            ? {}
            : { details: rpcError.details }),
        },
      };
    }
  };
}

type Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface RpcClientOptions {
  url: string;
  /** Short-lived service token, or a user token exchanged by the BFF. */
  token?: string;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  fetch?: Fetch;
}

export interface RpcClient {
  call<I = unknown, O = unknown>(
    service: string,
    method: string,
    args?: I,
  ): Promise<O>;
}

export function createRpcClient(options: RpcClientOptions): RpcClient {
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    async call<I = unknown, O = unknown>(
      service: string,
      method: string,
      args?: I,
    ): Promise<O> {
      const request: RpcRequest = {
        id: crypto.randomUUID(),
        service,
        method,
        args,
      };

      const response = await fetchImpl(options.url, {
        method: 'POST',
        credentials: options.credentials ?? 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
          ...options.headers,
        },
        body: JSON.stringify(request),
      });

      let body: RpcResponse;

      try {
        body = await response.json() as RpcResponse;
      } catch {
        throw new RpcError(
          'internal',
          `RPC endpoint returned HTTP ${response.status}`,
        );
      }

      if (!body.ok) {
        throw new RpcError(
          body.error.code,
          body.error.message,
          body.error.details,
        );
      }

      return body.result as O;
    },
  };
}

export async function contextFromSession(
  token: string,
  secret: string,
  options: VerifySessionOptions = {},
): Promise<RpcContext | null> {
  const session: SessionPayload | null = await verifySession(
    token,
    secret,
    options,
  );

  if (!session) return null;

  return {
    actor: session.sub,
    scopes: session.scopes,
  };
}
