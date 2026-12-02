import {
  createRpcRouter,
  RpcContext,
  RpcResponse,
  RpcRouterOptions,
  ServiceDefinition,
} from './rpc.ts';

export interface McpServerOptions extends RpcRouterOptions {
  name?: string;
  version?: string;
  protocolVersion?: string;
}

export interface JsonRpcRequest {
  jsonrpc?: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id?: string | number | null; result: unknown }
  | {
    jsonrpc: '2.0';
    id?: string | number | null;
    error: JsonRpcError;
  };

export type McpHandler = (
  request: JsonRpcRequest | JsonRpcRequest[],
  context: RpcContext,
) => Promise<JsonRpcResponse | JsonRpcResponse[] | null>;

interface ToolTarget {
  service: string;
  method: string;
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function sanitizeToolName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64);
}

function error(
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    ...(id === undefined ? {} : { id }),
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}

function result(
  id: string | number | null | undefined,
  value: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    ...(id === undefined ? {} : { id }),
    result: value,
  };
}

function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'null';
  return JSON.stringify(value, null, 2);
}

/**
 * Minimal MCP server over JSON-RPC. It exposes every RPC method as a tool and
 * leaves transport to the caller, so stdio, HTTP or a test harness all share
 * the same dispatcher.
 */
export function createMcpRouter(
  services: ServiceDefinition[],
  options: McpServerOptions = {},
): McpHandler {
  const router = createRpcRouter(services, options);
  const tools = new Map<string, ToolTarget>();
  const definitions: McpTool[] = [];

  for (const service of services) {
    for (const [method, definition] of Object.entries(service.methods)) {
      const name = sanitizeToolName(`${service.name}_${method}`);

      if (tools.has(name)) {
        throw new Error(`Duplicate MCP tool name "${name}"`);
      }

      tools.set(name, { service: service.name, method });
      definitions.push({
        name,
        description: definition.description ??
          `${service.name}.${method}`,
        inputSchema: definition.schema ?? {
          type: 'object',
          additionalProperties: true,
        },
      });
    }
  }

  const handleOne = async (
    request: JsonRpcRequest,
    context: RpcContext,
  ): Promise<JsonRpcResponse | null> => {
    if (request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return error(request.id, -32600, 'Invalid JSON-RPC request');
    }

    switch (request.method) {
      case 'initialize':
        return result(request.id, {
          protocolVersion: options.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: {
            name: options.name ?? 'atoms',
            version: options.version ?? '1.0.0',
          },
        });

      case 'notifications/initialized':
        return null;

      case 'ping':
        return result(request.id, {});

      case 'tools/list':
        return result(request.id, { tools: definitions });

      case 'tools/call': {
        const params = request.params as {
          name?: unknown;
          arguments?: unknown;
        } | undefined;

        if (typeof params?.name !== 'string') {
          return error(
            request.id,
            -32602,
            'tools/call expects { name, arguments }',
          );
        }

        const tool = tools.get(params.name);
        if (!tool) {
          return error(
            request.id,
            -32602,
            `Unknown tool "${params.name}"`,
          );
        }

        const response: RpcResponse = await router(
          {
            id: String(request.id ?? crypto.randomUUID()),
            service: tool.service,
            method: tool.method,
            args: params.arguments,
          },
          context,
        );

        if (!response.ok) {
          return result(request.id, {
            content: [{
              type: 'text',
              text: response.error.message,
            }],
            isError: true,
          });
        }

        return result(request.id, {
          content: [{
            type: 'text',
            text: textContent(response.result),
          }],
        });
      }

      default:
        return error(
          request.id,
          -32601,
          `Unknown method "${request.method}"`,
        );
    }
  };

  return async (request, context) => {
    if (Array.isArray(request)) {
      if (request.length === 0) {
        return error(null, -32600, 'Empty batch');
      }

      const responses: JsonRpcResponse[] = [];

      for (const item of request) {
        const response = await handleOne(item, context);
        if (response) responses.push(response);
      }

      return responses.length > 0 ? responses : null;
    }

    return await handleOne(request, context);
  };
}

export interface McpHttpOptions extends McpServerOptions {
  services: ServiceDefinition[];
  getContext: (
    request: Request,
  ) => RpcContext | null | Promise<RpcContext | null>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * POST-only MCP endpoint. A full Streamable HTTP transport can add SSE later;
 * this is enough for tools/list and tools/call from an MCP client.
 */
export function createMcpHttpHandler(
  options: McpHttpOptions,
): (request: Request) => Promise<Response> {
  const handle = createMcpRouter(options.services, options);

  return async (request) => {
    if (request.method !== 'POST') {
      return new Response('Method not allowed', {
        status: 405,
        headers: { allow: 'POST' },
      });
    }

    let payload: JsonRpcRequest | JsonRpcRequest[];

    try {
      payload = await request.json() as JsonRpcRequest | JsonRpcRequest[];
    } catch {
      return json(error(null, -32700, 'Parse error'), 400);
    }

    const context = await options.getContext(request);
    if (!context) {
      return json(error(null, -32001, 'Unauthorized'), 401);
    }

    const response = await handle(payload, context);
    if (response === null) return new Response(null, { status: 202 });

    return json(response);
  };
}
