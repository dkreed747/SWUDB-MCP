// Request authentication. The Worker serves one owner, who holds one shared token
// (the MCP_AUTH_TOKEN Worker secret). A request presents it either as
//   Authorization: Bearer <token>        (Claude Code, and claude.ai's request headers where offered)
//   a path: /mcp/<token>                 (any client that only lets you enter a URL)
// Everything else gets the same bare 404 as a path that does not exist, so an
// observer cannot tell that an MCP server or an auth scheme is behind the address.
// Pure logic: no Worker globals beyond Web Crypto, so it runs under plain Node in tests.

/** The path the MCP handler serves (createMcpHandler's default route). */
export const MCP_ROUTE = "/mcp";

/**
 * Shortest secret accepted. A shorter one fails closed: the token can travel in a URL,
 * so it must be long enough that guessing is hopeless (`openssl rand -hex 32` gives 64).
 */
export const MIN_TOKEN_LENGTH = 32;

/** Characters a token may use: URL-safe, so it can be a path segment without encoding. */
const TOKEN_CHARS = /^[A-Za-z0-9_-]+$/;

export type AuthDecision =
  /** Serve `request`: the original, or a copy whose path has had the token segment removed. */
  | { ok: true; request: Request }
  /** Refuse. "misconfigured": the secret is missing or unusable. "denied": no valid token presented. */
  | { ok: false; reason: "misconfigured" | "denied" };

/** Why the configured secret cannot be used, or undefined when it is usable. Never includes the value. */
export function secretProblem(secret: string | undefined): string | undefined {
  if (secret === undefined || secret === "") return "MCP_AUTH_TOKEN is not set";
  if (secret.length < MIN_TOKEN_LENGTH) return `MCP_AUTH_TOKEN is shorter than ${MIN_TOKEN_LENGTH} characters`;
  if (!TOKEN_CHARS.test(secret)) return "MCP_AUTH_TOKEN may contain only A-Z, a-z, 0-9, '_' and '-'";
  return undefined;
}

/** The token of an `Authorization: Bearer <token>` header, or "" if there is none. */
function bearerToken(request: Request): string {
  const match = /^Bearer +(\S+) *$/i.exec(request.headers.get("Authorization") ?? "");
  return match ? match[1] : "";
}

/** The `<token>` of a `/mcp/<token>` path, or "" if the path has another shape. */
function pathToken(pathname: string): string {
  const prefix = `${MCP_ROUTE}/`;
  if (!pathname.startsWith(prefix)) return "";
  const rest = pathname.slice(prefix.length);
  return rest.includes("/") ? "" : rest;
}

/**
 * Whether `a` equals `b`, in time that depends on neither value nor on where they differ.
 * Both are hashed first, so inputs of different lengths compare like any others.
 */
async function sameToken(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Decide whether `request` may reach the MCP handler, given the configured secret. */
export async function authorize(request: Request, secret: string | undefined): Promise<AuthDecision> {
  if (secretProblem(secret) !== undefined) return { ok: false, reason: "misconfigured" };
  const url = new URL(request.url);
  const fromPath = pathToken(url.pathname);
  // Both candidates are always compared, so timing does not reveal which one was presented.
  const [headerOk, pathOk] = await Promise.all([
    sameToken(bearerToken(request), secret as string),
    sameToken(fromPath, secret as string),
  ]);
  if (pathOk) {
    url.pathname = MCP_ROUTE;
    return { ok: true, request: new Request(url, request) };
  }
  if (headerOk) return { ok: true, request };
  return { ok: false, reason: "denied" };
}

/**
 * The one response for every refusal: a bare 404 with no body, the same whatever the reason.
 * Not 401: that would announce an auth scheme, and MCP clients answer a 401 by starting
 * OAuth discovery, which this server does not offer.
 */
export function denial(): Response {
  return new Response(null, { status: 404 });
}

type Handler<Env, Ctx> = (request: Request, env: Env, ctx: Ctx) => Response | Promise<Response>;

/**
 * Wrap a fetch handler so only authenticated requests reach it. `secretOf` reads the token from env.
 * A missing or unusable secret refuses every request and logs why (never the value), so the
 * owner can diagnose it in the Worker's logs while callers see only the usual 404.
 */
export function requireToken<Env, Ctx>(
  secretOf: (env: Env) => string | undefined,
  handler: Handler<Env, Ctx>,
  log: (message: string) => void = console.error,
): Handler<Env, Ctx> {
  return async (request, env, ctx) => {
    const secret = secretOf(env);
    const decision = await authorize(request, secret);
    if (decision.ok) return handler(decision.request, env, ctx);
    if (decision.reason === "misconfigured") {
      log(
        `Refusing all requests: ${secretProblem(secret)}. Set it with \`wrangler secret put MCP_AUTH_TOKEN --name <worker name>\` (or in .dev.vars for wrangler dev).`,
      );
    }
    return denial();
  };
}
