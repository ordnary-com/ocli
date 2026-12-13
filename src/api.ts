// The Cloud API client: https://api.ordnary.com/v1/<path>, Bearer token.
import { credentials } from "./config";
import { VERSION } from "./ui";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

export class AuthError extends Error {}

let dryRun = false;
export function setDryRun(v: boolean) {
  dryRun = v;
}

type Body = unknown;
type Options = {
  raw?: boolean;
  query?: Record<string, string | number | boolean | undefined>;
  token?: string;
  /** Send no token at all (the browser login runs before there is one). */
  anonymous?: boolean;
};

export async function request<T = any>(method: string, path: string, body?: Body, opts: Options = {}): Promise<T> {
  const creds = await credentials();
  const token = opts.token ?? creds.token;
  const qs = opts.query
    ? Object.entries(opts.query)
        .filter(([, v]) => v !== undefined && v !== "")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&")
    : "";
  const url = `${creds.apiUrl}/v1${path}${qs ? `?${qs}` : ""}`;

  if (dryRun && method !== "GET") {
    process.stdout.write(
      JSON.stringify({ method, url, body: opts.raw ? `<${(body as Uint8Array)?.byteLength ?? 0} bytes>` : body instanceof FormData ? "<form data>" : body }, null, 2) + "\n",
    );
    return {} as T;
  }
  if (!token && !opts.anonymous)
    throw new AuthError(creds.profile && creds.profile !== "default" ? `You are not logged in with profile ${creds.profile}.` : "You are not logged in.");

  const headers: Record<string, string> = {
    ...(!opts.anonymous && { authorization: `Bearer ${token}` }),
    accept: "application/json",
    "user-agent": `ocli/${VERSION} node/${process.versions.node}`,
  };
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers["content-type"] = opts.raw ? "application/octet-stream" : "application/json";

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : opts.raw || form ? (body as RequestInit["body"]) : JSON.stringify(body),
    });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    throw new ApiError(`Could not reach ${new URL(url).host}${cause ? ` (${cause})` : ""}.`, 0, "network", "Check your connection and try again.");
  }

  const text = await res.text();
  if (!res.ok) throw opts.anonymous ? plainError(res.status, text) : toApiError(res.status, text);
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

/** The error as the server put it, without hints that assume a token. */
function plainError(status: number, text: string): ApiError {
  try {
    const e = JSON.parse(text).error;
    if (e && typeof e === "object") return new ApiError(e.message ?? `HTTP ${status}`, status, e.code);
    if (typeof e === "string") return new ApiError(e, status);
  } catch {
    /* not JSON */
  }
  return new ApiError(text.trim() || `HTTP ${status}`, status);
}

function toApiError(status: number, text: string): ApiError {
  let message = text.trim();
  let code: string | undefined;
  try {
    const parsed = JSON.parse(text);
    const e = parsed.error;
    if (typeof e === "string") message = e;
    else if (e && typeof e === "object") (message = e.message ?? message), (code = e.code);
    else if (parsed.message) message = parsed.message;
    code ??= parsed.code;
  } catch {
    /* not JSON */
  }
  message = (message || `HTTP ${status}`).slice(0, 500);
  if (status === 401) return new ApiError("Your API token was not accepted.", status, code ?? "unauthorized", "Run `ocli login` with a valid token, or check ORDNARY_API_TOKEN.");
  if (status === 403) return new ApiError(message, status, code ?? "forbidden", "The token may not have access to this product. Edit its permissions under Account > API tokens.");
  if (status === 402) return new ApiError(message, status, code ?? "payment_required", "Activate the product in the console first: https://console.cloud.ordnary.com");
  if (status === 404) return new ApiError(message, status, code ?? "not_found");
  if (status === 429) return new ApiError(message, status, code ?? "rate_limited", "Wait a moment and try again.");
  return new ApiError(message, status, code);
}

/** A GET whose body is streamed, for downloads. */
export async function download(path: string): Promise<Response> {
  const creds = await credentials();
  if (!creds.token) throw new AuthError("You are not logged in.");
  const url = `${creds.apiUrl}/v1${path}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { authorization: `Bearer ${creds.token}`, "user-agent": `ocli/${VERSION} node/${process.versions.node}` } });
  } catch {
    throw new ApiError(`Could not reach ${new URL(url).host}.`, 0, "network", "Check your connection and try again.");
  }
  if (!res.ok) throw toApiError(res.status, await res.text());
  return res;
}

export const api = {
  get: <T = any>(path: string, query?: Options["query"]) => request<T>("GET", path, undefined, { query }),
  /** A FormData body is sent as multipart/form-data, anything else as JSON. */
  post: <T = any>(path: string, body?: Body) => request<T>("POST", path, body ?? {}),
  /** A Uint8Array body is sent as raw bytes, anything else as JSON. */
  put: <T = any>(path: string, body?: Body) =>
    body instanceof Uint8Array ? request<T>("PUT", path, body, { raw: true }) : request<T>("PUT", path, body ?? {}),
  patch: <T = any>(path: string, body?: Body) => request<T>("PATCH", path, body ?? {}),
  del: <T = any>(path: string) => request<T>("DELETE", path),
};

export const seg = encodeURIComponent;
