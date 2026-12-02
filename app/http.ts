import { createMcpRouter, JsonRpcRequest } from './mcp.ts';
import {
  createRpcRouter,
  RpcContext,
  RpcRequest,
  RpcRouterOptions,
  ServiceDefinition,
} from './rpc.ts';
import { bearerToken, parseCookie, verifySession } from './session.ts';

export interface HttpAuthOptions {
  secret: string;
  /** Expected `aud` claim, usually the service name. */
  audience?: string;
  cookieName?: string;
  /**
   * Browser origins allowed to call this service. When set, cookie-authenticated
   * state-changing requests must carry a matching `Origin` header.
   */
  allowOrigins?: string[];
  /** Custom authentication. Return null to reject the request. */
  context?: (
    request: Request,
  ) => RpcContext | null | Promise<RpcContext | null>;
}

export interface HttpOptions {
  services: ServiceDefinition[];
  auth?: HttpAuthOptions;
  /** Disable the `/mcp` endpoint. Defaults to true. */
  mcp?: boolean;
  onError?: RpcRouterOptions['onError'];
}

interface AuthResult {
  context: RpcContext;
  source: 'cookie' | 'bearer' | 'custom' | 'none';
}

const JSON_HEADERS = { 'content-type': 'application/json' };

function json(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function originAllowed(
  request: Request,
  auth: HttpAuthOptions | undefined,
): boolean {
  if (!auth?.allowOrigins) return true;

  const origin = request.headers.get('origin');
  if (!origin) return false;

  return auth.allowOrigins.includes('*') ||
    auth.allowOrigins.includes(origin);
}

function corsHeaders(
  request: Request,
  auth: HttpAuthOptions | undefined,
): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || !auth?.allowOrigins) return {};

  if (!auth.allowOrigins.includes('*') && !auth.allowOrigins.includes(origin)) {
    return {};
  }

  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    vary: 'Origin',
  };
}

async function authenticate(
  request: Request,
  auth: HttpAuthOptions | undefined,
): Promise<AuthResult | null> {
  if (!auth) {
    return { context: { scopes: [] }, source: 'none' };
  }

  if (auth.context) {
    const context = await auth.context(request);
    return context ? { context, source: 'custom' } : null;
  }

  const bearer = bearerToken(request.headers.get('authorization'));
  if (bearer) {
    const context = await verifySession(bearer, auth.secret, {
      audience: auth.audience,
    });
    return context
      ? {
        context: { actor: context.sub, scopes: context.scopes },
        source: 'bearer',
      }
      : null;
  }

  const token = parseCookie(
    request.headers.get('cookie'),
    auth.cookieName,
  );
  if (!token) return null;

  const session = await verifySession(token, auth.secret, {
    audience: auth.audience,
  });

  return session
    ? {
      context: { actor: session.sub, scopes: session.scopes },
      source: 'cookie',
    }
    : null;
}

function unauthorized(): Response {
  return json({
    ok: false,
    error: { code: 'unauthorized', message: 'Authentication required' },
  }, 401);
}

function forbidden(): Response {
  return json({
    ok: false,
    error: { code: 'forbidden', message: 'Origin is not allowed' },
  }, 403);
}

/**
 * Minimal HTTP adapter:
 *
 *   POST /rpc   -> RPC envelope
 *   POST /mcp   -> MCP JSON-RPC (tools/list, tools/call, ...)
 *   GET  /health
 *
 * Auth is resolved once per request from a Bearer token or an HttpOnly session
 * cookie. Cookie-authenticated writes require an allowed Origin when
 * `allowOrigins` is configured.
 */
export function createHttpHandler(
  options: HttpOptions,
): (request: Request) => Promise<Response> {
  const rpc = createRpcRouter(options.services, {
    onError: options.onError,
  });
  const mcp = createMcpRouter(options.services, {
    onError: options.onError,
  });

  return async (request) => {
    const url = new URL(request.url);
    const cors = corsHeaders(request, options.auth);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers':
            'content-type, authorization, x-csrf-token',
          'access-control-max-age': '86400',
        },
      });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return json({ ok: true }, 200, cors);
    }

    if (request.method === 'GET' && url.pathname === '/') {
      return json(
        {
          name: 'atoms',
          services: options.services.map((service) => ({
            name: service.name,
            methods: Object.keys(service.methods),
          })),
        },
        200,
        cors,
      );
    }

    if (request.method === 'POST' && url.pathname === '/rpc') {
      const auth = await authenticate(request, options.auth);
      if (!auth) return unauthorized();

      if (auth.source === 'cookie' && !originAllowed(request, options.auth)) {
        return forbidden();
      }

      let body: RpcRequest;

      try {
        body = await request.json() as RpcRequest;
      } catch {
        return json(
          {
            ok: false,
            error: { code: 'bad_request', message: 'Invalid JSON body' },
          },
          400,
          cors,
        );
      }

      const response = await rpc(body, auth.context);
      return json(response, 200, cors);
    }

    if (
      options.mcp !== false &&
      request.method === 'POST' &&
      url.pathname === '/mcp'
    ) {
      const auth = await authenticate(request, options.auth);
      if (!auth) return unauthorized();

      if (auth.source === 'cookie' && !originAllowed(request, options.auth)) {
        return forbidden();
      }

      let body: JsonRpcRequest | JsonRpcRequest[];

      try {
        body = await request.json() as JsonRpcRequest | JsonRpcRequest[];
      } catch {
        return json(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          },
          400,
          cors,
        );
      }

      const response = await mcp(body, auth.context);
      if (response === null) {
        return new Response(null, { status: 202, headers: cors });
      }

      return json(response, 200, cors);
    }

    return json(
      {
        ok: false,
        error: { code: 'not_found', message: 'Not found' },
      },
      404,
      cors,
    );
  };
}

export interface ServeHttpOptions extends HttpOptions {
  port?: number;
  hostname?: string;
}

export function serveHttp(
  options: ServeHttpOptions,
): Deno.HttpServer {
  const { port = 8000, hostname, ...http } = options;

  return Deno.serve(
    {
      port,
      ...(hostname === undefined ? {} : { hostname }),
    },
    createHttpHandler(http),
  );
}
