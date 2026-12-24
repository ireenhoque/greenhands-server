// Better Auth session verification for the Express API.
//
// Two credential paths are supported (see attachAuth at the bottom):
//   1. `Authorization: Bearer <jwt>` — Better Auth JWT plugin tokens,
//      verified in db/jwt.js against the auth server's JWKS endpoint.
//   2. The signed Better Auth session cookie — the original path, kept
//      for compatibility (same semantics as before JWT support).
//
// In both cases the token/cookie is resolved against Better Auth's own
// `session`/`user` collections in the shared MongoDB database, so the
// organizer identity attached to a write request is ALWAYS the session
// user's — never anything the client claims in the request body.
// The Next.js app authenticates with Better Auth, whose session cookie lives
// in the browser. Because cookies are host-scoped (ports are not part of the
// cookie domain), the same cookie is automatically sent to this server when
// the frontend fetches it (localhost:3000 -> localhost:5000 in dev), with
// `credentials: "include"` and CORS `credentials: true` (already configured
// in index.js). The cookie is Better Auth's signed session cookie:
//
//   name:  better-auth.session_token   |  __Secure-better-auth.session_token
//   value: encodeURIComponent(token + "." + base64(HMAC-SHA256(token, secret)))
//
// (format verified against better-auth@1.7.14's bundled better-call source:
//  dist/crypto.mjs signCookieValue / dist/context.mjs getSignedCookie)
//
// Verifying the HMAC here proves the cookie was minted by Better Auth with
// the shared secret. The token is then resolved against Better Auth's own
// `session` and `user` collections in the shared MongoDB database, so the
// organizer identity attached to a write request is ALWAYS the session
// user's — never anything the client claims in the request body.

import crypto from "node:crypto";
import { getDb } from "./connection.js";
import { resolveJwtUser } from "./jwt.js";

// Session cookie names, both variants Better Auth may use (HTTPS adds the
// __Secure- prefix automatically in production).
const SESSION_COOKIE_NAMES = [
  "better-auth.session_token",
  "__Secure-better-auth.session_token",
];

/**
 * Reads and verifies the Better Auth session cookie from a request.
 *
 * @param {string} cookieHeader - the raw `req.headers.cookie` value
 * @returns {Promise<{ id: string, email: string, name: string } | null>}
 *          the authenticated user, or null when there is no valid session.
 */
export async function verifySession(cookieHeader) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    // Misconfiguration is a server problem, not an auth problem — surface it
    // once so the operator notices (the request is still treated as signed
    // out by the middleware; 500s from handlers are handled by index.js).
    console.error(
      "BETTER_AUTH_SECRET is not set — write endpoints that need to identify the signed-in user will reject requests. Add the same value the Next.js app uses."
    );
    return null;
  }

  // Minimal Cookie-header parse: only one specific cookie is needed.
  const cookies = new Map();
  for (const chunk of (cookieHeader || "").split(";")) {
    const eq = chunk.indexOf("=");
    if (eq === -1) continue;
    const key = chunk.slice(0, eq).trim();
    let value = chunk.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    tryDecode(value, cookies, key);
  }

  const raw = SESSION_COOKIE_NAMES.map((name) => cookies.get(name)).find(
    (value) => value !== undefined
  );
  if (!raw) return null;

  // Same parsing as Better Auth's getSignedCookie: split at the LAST dot,
  // signature must be 44 base64 characters ending with "=".
  const dot = raw.lastIndexOf(".");
  if (dot < 1) return null;
  const token = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  if (!token || signature.length !== 44 || !signature.endsWith("=")) return null;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(token)
    .digest("base64");
  if (
    expected.length !== signature.length ||
    !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
  ) {
    return null;
  }

  // Resolve the token against Better Auth's own session + user documents in
  // the shared database (same cluster/db the events collection lives in).
  const db = getDb();
  const session = await db.collection("session").findOne({ token });
  if (!session || !session.userId) return null;
  if (session.expiresAt && new Date(session.expiresAt) <= new Date()) {
    return null;
  }

  const user = await db.collection("user").findOne({ _id: session.userId });
  if (!user || !user.email) return null;

  return { id: String(user._id), email: user.email, name: user.name || "" };
}

// decodeURIComponent wrapper kept in its own function so a malformed value
// simply records the undecoded string instead of throwing.
function tryDecode(value, cookies, key) {
  if (!value.includes("%")) {
    cookies.set(key, value);
    return;
  }
  try {
    cookies.set(key, decodeURIComponent(value));
  } catch {
    cookies.set(key, value);
  }
}

/**
 * Attaches `req.auth` (or null) to every request — read-only, never rejects.
 *
 * Two credential sources, mutually exclusive per request:
 *
 * 1. `Authorization: Bearer <jwt>` — the Better Auth JWT plugin token
 *    (verified against the auth server's JWKS; see db/jwt.js). An explicit
 *    Bearer header is authoritative: when it fails verification the request
 *    is simply treated as signed out (401 from requireAuth) — it does NOT
 *    fall back to the cookie, so an expired token can never mask itself by
 *    riding on a still-valid session.
 * 2. The Better Auth signed session cookie (legacy path, verified by
 *    verifySession) — unchanged backward-compatible behavior for requests
 *    that predate the JWT flow or omit the header completely.
 */
export function attachAuth(req, _res, next) {
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(
    req.headers?.authorization || ""
  );

  if (bearerMatch) {
    resolveJwtUser(bearerMatch[1].trim())
      .then((user) => {
        req.auth = user;
        next();
      })
      .catch(next);

    return;
  }

  verifySession(req.headers.cookie)
    .then((user) => {
      req.auth = user;
      next();
    })
    .catch(next);
}

/**
 * Guards write endpoints: responds 401 when there is no valid session or
 * valid JWT. (Use together with per-resource ownership checks in the route
 * handlers — 403 answers, below handlers, cover "authenticated but not
 * allowed".)
 */
export function requireAuth(req, res, next) {
  if (!req.auth) {
    return res.status(401).json({
      success: false,
      message: "Sign in to continue.",
    });
  }
  next();
}
