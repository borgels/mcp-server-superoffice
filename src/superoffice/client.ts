import { ConfigError, readEnvBoolean, readEnvInteger, readEnvString, type Env } from '../config-env.js';
import {
  SuperofficeHttpError,
  describeUrl,
  invalidFieldNames,
  parseRetryAfterMs,
  requestIdFrom,
  SecretRedactor,
  UpstreamRedirectError,
} from '../errors.js';
import { USER_AGENT } from '../version.js';

export interface SuperofficeClientOptions {
  /**
   * OAuth access token of the signed-in SuperOffice user (sent as a Bearer token). When omitted, read from
   * SUPEROFFICE_ACCESS_TOKEN in `credentialEnv`. SuperOffice access tokens last one hour; renewing them with the
   * refresh token is the host's job (see docs/configuration.md).
   */
  accessToken?: string;
  /**
   * The tenant's web API address, as the `webapi_url` claim of the id_token gives it
   * (`https://<host>.superoffice.com/<tenant>/api`). When omitted, read from SUPEROFFICE_BASE_URL in `credentialEnv`.
   */
  baseUrl?: string;
  /**
   * Where omitted credentials (accessToken, baseUrl) are read from. Defaults to
   * process.env for the standalone server. The gateway passes `{}`, so an
   * embedded instance only ever uses the credentials it was given.
   */
  credentialEnv?: Env;
  fetchImpl?: typeof fetch;
  /** Per-attempt timeout covering headers and body (default 30 s, env SUPEROFFICE_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Maximum number of concurrent upstream requests from this client (default 4, env SUPEROFFICE_MAX_CONCURRENCY). */
  maxConcurrency?: number;
  /** Largest successful response body read, in bytes (default 10 MB, env SUPEROFFICE_MAX_RESPONSE_BYTES). */
  maxResponseBytes?: number;
  /** Total attempts for idempotent GETs on 429/502/503/504 and transient network errors (default 3). */
  maxAttempts?: number;
  /** Base delay of the exponential backoff between retries (default 500 ms). */
  retryBaseDelayMs?: number;
  /**
   * Total time one call may spend waiting between retries (default 10 s). A
   * Retry-After that does not fit in the remaining budget is not waited for;
   * the response is returned to the caller instead.
   */
  retryBudgetMs?: number;
  /** Allow a base URL outside UPSTREAM_HOST_SUFFIXES (env SUPEROFFICE_ALLOW_CUSTOM_BASE_URL=true). */
  allowCustomBaseUrl?: boolean;
  /**
   * Allow a loopback base URL (localhost, 127.0.0.1, ::1, over http or https), for local mocks. Default true for the
   * standalone server; the gateway passes false unless the host allows it (allowLoopbackBaseUrl).
   */
  allowLoopbackBaseUrl?: boolean;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export type QueryValue = string | number | boolean | null | undefined;

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';


/** Header that carries the access token ("Authorization: Bearer ..."); error text redaction follows it. */
export const API_KEY_HEADER = 'Authorization';

/**
 * Hosts the access token may be sent to (exact host or any subdomain), e.g.
 * ['api.vendor.com']. Empty: any https host. Loopback http is allowed for
 * local mocks in the standalone server, and in the gateway only when the host
 * passes allowLoopbackBaseUrl.
 */
export const UPSTREAM_HOST_SUFFIXES: readonly string[] = ['superoffice.com'];

/**
 * The web API hosts of SuperOffice's Online environments, as the webapi_url claim gives them: production (online,
 * online2, online3 ..., app), development (sod, sod2 ..., app-sod) and stage (stage, qaonline, app-stage). Any other
 * host on superoffice.com (the marketing site, a login page) is refused unless SUPEROFFICE_ALLOW_CUSTOM_BASE_URL is set.
 */
export const SUPEROFFICE_ONLINE_HOST = /^(?:online\d{0,2}|sod\d{0,2}|stage\d{0,2}|qaonline\d{0,2}|app|app-sod|app-stage)\.superoffice\.com$/;

/**
 * The writes this server sends, by method and path below the tenant's API address. Anything else is refused before a
 * token is put in a header, so no tool can reach an administrative endpoint (users, roles, lists, field layouts).
 */
/** Query parameters SuperOffice requires even when empty (the Cc and Bcc of a reply that is sent). */
const KEEP_EMPTY_QUERY = new Set(['cc', 'bcc']);

export const ALLOWED_WRITES: ReadonlyArray<{ method: HttpMethod; path: RegExp }> = [
  { method: 'POST', path: /^\/v1\/(Contact|Person|Sale|Appointment|Project|Ticket|TicketMessage)$/ },
  { method: 'PATCH', path: /^\/v1\/(Contact|Person|Sale|Appointment|Project|Ticket)\/\d+$/ },
  { method: 'POST', path: /^\/v1\/Person\/\d+\/MoveTo\/\d+$/ },
  { method: 'POST', path: /^\/v1\/TicketMessage\/\d+\/Send$/ },
  { method: 'DELETE', path: /^\/v1\/Appointment\/\d+$/ },
  { method: 'POST', path: /^\/v1\/ProjectMember$/ },
  { method: 'POST', path: /^\/v1\/Selection\/\d+\/Members\/AddPerson$/ },
];

export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_RESPONSE_BYTES_LIMIT = 100 * 1024 * 1024;

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
/** Largest delay accepted by Node timers. */
const MAX_TIMER_MS = 2_147_483_647;
/** Error codes (on `error.cause`) of connection-level failures worth retrying. */
/** System error codes a network error may name: a fixed list, so no other text from a cause is ever shown. */
const SHOWN_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * The client as handed to tool handlers. Read-only tools get a view whose
 * non-GET methods throw (see readOnlyClient), so the write gate does not
 * depend on tool annotations alone.
 */
export interface UpstreamClient {
  get<T>(path: string, query?: Record<string, QueryValue>): Promise<T>;
  post<T>(path: string, body?: unknown, query?: Record<string, QueryValue>): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  /** A JSON Patch (RFC 6902) of an entity: only the fields in the operations change. */
  patch<T>(path: string, operations: unknown[]): Promise<T>;
  delete<T>(path: string): Promise<T>;
}

/**
 * A view of the client that only allows GET. A read-only tool that needs a
 * POST (e.g. a search endpoint that takes a body) should get an explicit,
 * named method here rather than the full client.
 */
export function readOnlyClient(client: UpstreamClient, toolName: string): UpstreamClient {
  const refuse = (method: string) => async () => {
    throw new Error(`Read-only tool ${toolName} attempted an upstream ${method}; refused.`);
  };
  return {
    get: (path, query) => client.get(path, query),
    post: refuse('POST'),
    put: refuse('PUT'),
    patch: refuse('PATCH'),
    delete: refuse('DELETE'),
  };
}

/**
 * Client for the upstream API. Authenticates with a single access token header.
 *
 * Redirects are never followed, so the key cannot be forwarded to another
 * origin. Idempotent GETs are retried with backoff on throttling, gateway
 * errors and transient network failures; other methods are never retried.
 * A missing access token or base URL only fails when a request is made, so the
 * tool list can be read without credentials.
 *
 * Each client owns a SecretRedactor holding its own key and key header;
 * errors raised by the client, and the audit and tool results of calls
 * made through it, are redacted with it.
 */
export class SuperofficeClient implements UpstreamClient {
  readonly redactor: SecretRedactor;
  private readonly accessToken?: string;
  readonly baseUrl?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryBudgetMs: number;
  private readonly semaphore: Semaphore;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: SuperofficeClientOptions = {}) {
    const credentialEnv = options.credentialEnv ?? process.env;
    this.accessToken = options.accessToken ?? readEnvString('SUPEROFFICE_ACCESS_TOKEN', credentialEnv);
    this.redactor = new SecretRedactor().addHeader(API_KEY_HEADER).addSecret(this.accessToken);
    const baseUrl = options.baseUrl ?? readEnvString('SUPEROFFICE_BASE_URL', credentialEnv);
    if (baseUrl !== undefined) {
      this.baseUrl = trimTrailingSlash(baseUrl);
      assertSafeBaseUrl(
        this.baseUrl,
        options.allowCustomBaseUrl ?? readEnvBoolean('SUPEROFFICE_ALLOW_CUSTOM_BASE_URL', false),
        options.allowLoopbackBaseUrl ?? true,
      );
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = intOption('timeoutMs', options.timeoutMs, 'SUPEROFFICE_TIMEOUT_MS', 30_000, 1, MAX_TIMER_MS);
    this.maxResponseBytes = intOption(
      'maxResponseBytes',
      options.maxResponseBytes,
      'SUPEROFFICE_MAX_RESPONSE_BYTES',
      DEFAULT_MAX_RESPONSE_BYTES,
      1,
      MAX_RESPONSE_BYTES_LIMIT,
    );
    this.semaphore = new Semaphore(
      intOption('maxConcurrency', options.maxConcurrency, 'SUPEROFFICE_MAX_CONCURRENCY', 4, 1, 64),
    );
    this.maxAttempts = intOption('maxAttempts', options.maxAttempts, undefined, 3, 1, 10);
    this.retryBaseDelayMs = intOption('retryBaseDelayMs', options.retryBaseDelayMs, undefined, 500, 0, 60_000);
    this.retryBudgetMs = intOption('retryBudgetMs', options.retryBudgetMs, undefined, 10_000, 0, 600_000);
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async get<T>(path: string, query?: Record<string, QueryValue>): Promise<T> {
    return this.request<T>('GET', this.buildUrl(path, query));
  }

  async post<T>(path: string, body?: unknown, query?: Record<string, QueryValue>): Promise<T> {
    return this.request<T>('POST', this.buildUrl(path, query), body);
  }

  async put<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('PUT', this.buildUrl(path), body);
  }

  async patch<T>(path: string, operations: unknown[]): Promise<T> {
    return this.request<T>('PATCH', this.buildUrl(path), operations);
  }

  async delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', this.buildUrl(path));
  }

  buildUrl(path: string, query?: Record<string, QueryValue>): string {
    if (!this.baseUrl) {
      throw new Error('Missing SUPEROFFICE_BASE_URL. Set it in the MCP server environment.');
    }
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${normalizedPath}`);

    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null || (value === '' && !KEEP_EMPTY_QUERY.has(key))) {
        continue;
      }
      url.searchParams.set(key, String(value));
    }

    return url.toString();
  }

  private headers(): Record<string, string> {
    if (!this.accessToken) {
      throw new Error('Missing SUPEROFFICE_ACCESS_TOKEN. Set it in the MCP server environment.');
    }
    return {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      [API_KEY_HEADER]: `Bearer ${this.accessToken}`,
    };
  }

  private async request<T>(method: HttpMethod, url: string, body?: unknown): Promise<T> {
    if (method !== 'GET') {
      const base = new URL(`${this.baseUrl ?? ''}/`).pathname;
      const full = new URL(url).pathname;
      // Only a path under the configured base is held against the list; anything else is refused.
      const pathname = full.startsWith(base) ? full.slice(base.length - 1) : '';
      if (!pathname || !ALLOWED_WRITES.some(entry => entry.method === method && entry.path.test(pathname))) {
        throw new Error(`Refused: ${method} to that SuperOffice path is not among the writes this server sends.`);
      }
    }
    const headers = this.headers();
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    return this.execute(method, url, init, async response => {
      if (isRedirect(response.status)) {
        await discardBody(response);
        throw new UpstreamRedirectError(this.redactor.redact(redirectRefusedMessage(response, method, url)), {
          status: response.status,
          requestId: requestIdFrom(response.headers),
        });
      }

      if (!response.ok) {
        // The body is the vendor's text: it is never put into an error, a result or an audit record. Of a refused
        // request (400, 422) only the names of the fields it calls wrong are kept, in the form of an identifier.
        const fields = response.status === 400 || response.status === 422 ? await refusedFieldNames(response) : undefined;
        if (fields === undefined) await discardBody(response);
        throw new SuperofficeHttpError({
          status: response.status,
          url: describeUrl(url),
          retryAfter: response.headers.get('retry-after') ?? undefined,
          requestId: requestIdFrom(response.headers),
          fields,
        });
      }

      return (await readResponseBody(response, this.maxResponseBytes)) as T;
    });
  }

  /**
   * Run one logical request: limit concurrency, apply the timeout, and retry
   * idempotent GETs on retryable statuses and transient network errors
   * within the retry budget. `handle` runs while the concurrency slot is
   * held, so body reads count against it.
   */
  private async execute<R>(
    method: HttpMethod,
    url: string,
    init: RequestInit,
    handle: (response: Response) => Promise<R>,
  ): Promise<R> {
    const maxAttempts = method === 'GET' ? this.maxAttempts : 1;
    let slept = 0;

    for (let attempt = 1; ; attempt += 1) {
      const canRetry = attempt < maxAttempts;
      let delayMs: number | undefined;
      const release = await this.semaphore.acquire();
      try {
        const signal = AbortSignal.timeout(this.timeoutMs);
        let response: Response | undefined;
        try {
          response = await this.fetchImpl(url, { ...init, redirect: 'manual', signal });
        } catch (error) {
          delayMs = canRetry && isTransientNetworkError(error) ? this.retryDelay(attempt, undefined, slept) : undefined;
          if (delayMs === undefined) {
            throw this.transportError(method, url, error);
          }
        }

        if (response) {
          if (canRetry && RETRYABLE_STATUS.has(response.status)) {
            delayMs = this.retryDelay(attempt, parseRetryAfterMs(response.headers.get('retry-after')), slept);
          }
          if (delayMs === undefined) {
            try {
              return await handle(response);
            } catch (error) {
              // Failures while reading the body surface as raw fetch errors.
              if (isTimeoutError(error)) {
                throw this.transportError(method, url, error);
              }
              if (!isTransientNetworkError(error)) {
                throw error;
              }
              delayMs = canRetry ? this.retryDelay(attempt, undefined, slept) : undefined;
              if (delayMs === undefined) {
                throw this.transportError(method, url, error);
              }
            }
          }
          await discardBody(response);
        }
      } finally {
        release();
      }
      // Wait outside the concurrency slot.
      const wait = delayMs ?? 0;
      slept += wait;
      await this.sleep(wait);
    }
  }

  /**
   * Delay before the next attempt: exponential backoff with jitter, or the
   * server's Retry-After if longer. Undefined when the wait would exceed the
   * remaining retry budget (the caller then gives up).
   */
  private retryDelay(attempt: number, retryAfterMs: number | undefined, slept: number): number | undefined {
    const backoff = this.retryBaseDelayMs * 2 ** (attempt - 1) + Math.random() * this.retryBaseDelayMs;
    const delay = Math.max(backoff, retryAfterMs ?? 0);
    return slept + delay > this.retryBudgetMs ? undefined : delay;
  }

  // Our own words with the method only: the address is configuration and is not quoted.
  private transportError(method: HttpMethod, _url: string, error: unknown): Error {
    if (isTimeoutError(error)) {
      return new Error(this.redactor.redact(`SuperOffice API request timed out after ${this.timeoutMs} ms (${method}).`));
    }
    // Only a system error code (ECONNREFUSED, ENOTFOUND, ...) from the cause, never its message.
    const code = (error instanceof Error ? (error.cause as { code?: unknown } | undefined)?.code : undefined) ?? undefined;
    const shown = typeof code === 'string' && SHOWN_NETWORK_CODES.has(code) ? ` (${code})` : '';
    return new Error(this.redactor.redact(`Network error calling the SuperOffice API (${method})${shown}.`), { cause: error });
  }
}

/** Option value if given (validated), else the environment variable (if any), else the default. */
function intOption(
  optionName: string,
  value: number | undefined,
  envName: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value !== undefined) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      // The value is not quoted: an option may hold a secret put there by mistake.
      throw new ConfigError(`${optionName} must be an integer between ${min} and ${max}.`);
    }
    return value;
  }
  return envName ? readEnvInteger(envName, fallback, { min, max }) : fallback;
}

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) {
      await new Promise<void>(resolve => this.waiters.push(resolve));
    } else {
      this.active += 1;
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next(); // hand the slot over directly
      } else {
        this.active -= 1;
      }
    };
  }
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

/** The redirect's Location is the vendor's text and is never quoted; only the status and our own request. */
function redirectRefusedMessage(response: Response, method: HttpMethod, _url: string): string {
  return (
    `SuperOffice API responded with a redirect (HTTP ${response.status}) for ${method}; ` +
    'redirects are not followed. Check SUPEROFFICE_BASE_URL.'
  );
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** fetch reports connection failures as TypeError with a coded cause; only those are retried. */
function isTransientNetworkError(error: unknown): boolean {
  if (!(error instanceof TypeError)) {
    return false;
  }
  return causeCodes(error.cause).some(code => TRANSIENT_NETWORK_CODES.has(code));
}

function causeCodes(cause: unknown, depth = 0): string[] {
  if (typeof cause !== 'object' || cause === null || depth > 3) {
    return [];
  }
  const codes: string[] = [];
  const { code, errors, cause: inner } = cause as { code?: unknown; errors?: unknown; cause?: unknown };
  if (typeof code === 'string') {
    codes.push(code);
  }
  if (Array.isArray(errors)) {
    for (const entry of errors) {
      codes.push(...causeCodes(entry, depth + 1));
    }
  }
  codes.push(...causeCodes(inner, depth + 1));
  return codes;
}

/** Read at most `limit` bytes of the body; cancels the rest and reports whether it was longer. */
async function readUpTo(response: Response, limit: number): Promise<{ bytes: Uint8Array; exceeded: boolean }> {
  if (!response.body) {
    return { bytes: new Uint8Array(0), exceeded: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (total + value.byteLength > limit) {
      chunks.push(value.subarray(0, limit - total));
      total = limit;
      exceeded = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, exceeded };
}

/** Largest body of a refused request read for its field names. */
const REFUSED_BODY_LIMIT = 64 * 1024;

/**
 * The field names a refused request's body calls wrong (invalidFieldNames), reading at most REFUSED_BODY_LIMIT bytes.
 * Anything that goes wrong while reading gives no names; the error is then the status alone.
 */
async function refusedFieldNames(response: Response): Promise<string[]> {
  try {
    const { bytes, exceeded } = await readUpTo(response, REFUSED_BODY_LIMIT);
    if (exceeded) return [];
    return invalidFieldNames(JSON.parse(new TextDecoder().decode(bytes)) as unknown);
  } catch {
    await discardBody(response);
    return [];
  }
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore
  }
}

/** Successful bodies are read up to maxBytes; a larger response is an error, not a truncated result. */
async function readResponseBody(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discardBody(response);
    throw new Error(`SuperOffice API response of ${declared} bytes exceeds the ${maxBytes} byte limit (SUPEROFFICE_MAX_RESPONSE_BYTES).`);
  }
  let read: { bytes: Uint8Array; exceeded: boolean };
  try {
    read = await readUpTo(response, maxBytes);
  } catch (error) {
    // A timeout or a dropped connection goes on to execute(), which reports it as a transport error. Anything else
    // thrown while reading the body is replaced by a fixed text: its message is not ours.
    if (isTimeoutError(error) || isTransientNetworkError(error)) {
      throw error;
    }
    throw new Error('The SuperOffice API response could not be read.');
  }
  const { bytes, exceeded } = read;
  if (exceeded) {
    throw new Error(`SuperOffice API response exceeds the ${maxBytes} byte limit (SUPEROFFICE_MAX_RESPONSE_BYTES).`);
  }
  const text = new TextDecoder().decode(bytes);
  if (!text) {
    return null;
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return text;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function trimTrailingSlash(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end -= 1;
  }
  return value.slice(0, end);
}

function assertSafeBaseUrl(baseUrl: string, allowCustomHost: boolean, allowLoopback: boolean): void {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ConfigError('SUPEROFFICE_BASE_URL is not a valid URL.');
  }

  if (parsed.username || parsed.password || baseUrl.includes('?') || baseUrl.includes('#')) {
    throw new ConfigError('SUPEROFFICE_BASE_URL must not contain credentials, a query string or a fragment.');
  }

  if (isLocalHost(parsed.hostname)) {
    if (!allowLoopback) {
      throw new ConfigError('Refusing a loopback base URL: this instance does not allow one (allowLoopbackBaseUrl).');
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return;
  }

  // The tenant's API address: one path segment naming the tenant, then /api (as the webapi_url claim gives it).
  if (!allowCustomHost && !/^\/[A-Za-z0-9_-]{1,64}\/api$/.test(parsed.pathname)) {
    throw new ConfigError('SUPEROFFICE_BASE_URL must be the tenant web API address: https://<host>.superoffice.com/<tenant>/api.');
  }

  if (parsed.protocol !== 'https:') {
    throw new ConfigError(
      // The scheme is not quoted: it is part of a configuration value.
      'Refusing to send the access token over a scheme other than https://. Use https:// (loopback http:// is allowed for local mocks).',
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (allowCustomHost || SUPEROFFICE_ONLINE_HOST.test(host)) {
    return;
  }

  // The host is not quoted: it is a configuration value.
  throw new ConfigError(
    'Refusing to send the access token to that host: SUPEROFFICE_BASE_URL must be a SuperOffice Online web API host on ' +
      `${UPSTREAM_HOST_SUFFIXES.join(', ')} (online, sod or stage). Set SUPEROFFICE_ALLOW_CUSTOM_BASE_URL=true to allow another host.`,
  );
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}
