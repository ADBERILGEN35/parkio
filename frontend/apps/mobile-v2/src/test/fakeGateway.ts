import { apiClient } from '@/services/api';

/**
 * A fake gateway behind the app's real api client: only the HTTP adapter is replaced, so requests
 * still pass the real request/response interceptors (Authorization stamping, 401 → shared
 * refresh → retry). Unknown routes reject, so a test sees every call the app makes.
 */
export interface GatewayRequest {
  /** `METHOD /path`, e.g. `POST /auth/logout-all`. */
  readonly call: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

export interface GatewayReply {
  readonly status: number;
  readonly data?: unknown;
  /** Lower-case names, as axios gives them. */
  readonly headers?: Record<string, string>;
}

/** Answers a request, at once or later: a test can hold a reply until something else happens. */
export type GatewayRoute = (request: GatewayRequest) => GatewayReply | Promise<GatewayReply>;

export function gatewayErrorBody(code: string) {
  return { code, message: code, traceId: 'trace-test', timestamp: '2026-11-30T10:00:00Z' };
}

/** Installs the fake gateway; returns the requests it saw and an uninstall. */
export function installFakeGateway(
  routes: Record<string, GatewayRoute>,
  onRequest?: (request: GatewayRequest) => void,
): { seen: GatewayRequest[]; uninstall: () => void } {
  const original = apiClient.defaults.adapter;
  const seen: GatewayRequest[] = [];
  apiClient.defaults.adapter = async (config) => {
    const authorization = config.headers.get('Authorization');
    const request: GatewayRequest = {
      call: `${config.method?.toUpperCase()} ${config.url}`,
      authorization: typeof authorization === 'string' ? authorization : null,
      body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
    };
    seen.push(request);
    onRequest?.(request);
    const route = routes[request.call];
    if (!route) {
      throw new Error(`unexpected request ${request.call}`);
    }
    const reply = await route(request);
    const response = {
      status: reply.status,
      statusText: String(reply.status),
      data: reply.data ?? '',
      headers: reply.headers ?? {},
      config,
      request: {},
    };
    if (reply.status >= 200 && reply.status < 300) {
      return response;
    }
    // The shape the api-client's error mapping reads from an axios error.
    throw Object.assign(new Error(`Request failed with status code ${reply.status}`), {
      isAxiosError: true,
      code: 'ERR_BAD_RESPONSE',
      config,
      response,
    });
  };
  return {
    seen,
    uninstall: () => {
      apiClient.defaults.adapter = original;
    },
  };
}
