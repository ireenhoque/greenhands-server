// Better Auth JWT verification for the Express API.
//
// The Next.js app's Better Auth instance runs the official JWT plugin
// (better-auth@1.7.14, "better-auth/plugins/jwt"), which
//
//   - GET {BETTER_AUTH_URL}/api/auth/token → mints a short-lived (15m),
//     asymmetrically signed (Ed25519) JWT for the current session
//   - GET {BETTER_AUTH_URL}/api/auth/jwks  → publishes the public keys
//
// This module verifies those JWTs with the standard JOSE flow:
// createRemoteJWKSET (fetched from Better Auth's public JWKS endpoint, with
// jose's built-in key caching/rotation) + jwtVerify. Nothing here trusts
// unverified claims — identity (the "sub" user id) is only used AFTER the
// signature, expiry, issuer, audience, and algorithm pass verification, and
// the name/email are resolved from Better Auth's own `user` collection in
// the shared MongoDB database (the same documents the auth server reads).
//
// ❗ There is NO HMAC shortcut here: the JWT plugin signs with asymmetric
// keys, so the Express server never shares a signing secret for tokens —
// a forged token can only verify if it is signed by the real private key,
// which lives (encrypted by BETTER_AUTH_SECRET) in Better Auth's `jwks`
// collection and is never exposed.

import { createRemoteJWKSet, jwtVerify } from "jose";
import { getDb } from "./connection.js";
import { ObjectId } from "mongodb";

/** Removes trailing slashes so "http://host:3000/" matches "http://host:3000". */
function trimSlash(value) {
  return value.trim().replace(/\/+$/, "");
}

// Where Better Auth (the JWKS source) runs. Same origin the Next.js app
// itself uses as BETTER_AUTH_URL; CLIENT_URL is the usual fallback in dev
// since both servers share the app origin. Override with JWT_ISSUER /
// JWT_AUDIENCE if the auth API is ever served from elsewhere.
const AUTH_URL = trimSlash(
  process.env.BETTER_AUTH_URL?.trim() || process.env.CLIENT_URL?.trim() || ""
);

// iss/aud the JWT plugin writes (must match src/lib/auth.ts's
// BETTER_AUTH_URL). Explicit env overrides keep exotic deployments (auth
// behind a proxy path) verifiable without code changes.
const EXPECTED_ISSUER = trimSlash(
  process.env.JWT_ISSUER?.trim() || AUTH_URL
);
const EXPECTED_AUDIENCE = trimSlash(
  process.env.JWT_AUDIENCE?.trim() || EXPECTED_ISSUER
);

// The Better Auth JWT plugin only provisions asymmetric keys
// (EdDSA/ES*/PS256/RS256). Pinned here so a symmetric "alg" confusion can
// never pass verification — the JWKS contains no shared secrets.
const ALLOWED_ALGORITHMS = ["EdDSA", "ES256", "ES512", "PS256", "RS256"];

// jose caches fetched keys and re-hits /jwks when an external key id
// (kid) is unknown — that covers Better Auth's key rotation automatically.
let remoteJwks = null;

function getRemoteJwks() {
  if (!AUTH_URL) return null;
  if (!remoteJwks) {
    remoteJwks = createRemoteJWKSet(new URL(`${AUTH_URL}/api/auth/jwks`), {
      cacheMaxAge: 10 * 60 * 1000, // refresh published keys at most every 10m
      cooldownDuration: 30 * 1000,
    });
  }
  return remoteJwks;
}

/**
 * Verifies a JWT and resolves the authenticated user, or null when the
 * token is missing/malformed/invalid/expired or the user no longer exists.
 *
 * Throws only on infrastructure failures (JWKS unreachable, DB down) so the
 * caller's error handler distinguishes 500s from 401s.
 *
 * @param {string} token - the raw JWT (without the "Bearer " scheme)
 * @returns {Promise<{ id: string, email: string, name: string } | null>}
 */
export async function resolveJwtUser(token) {
  const jwks = getRemoteJwks();

  if (!jwks) {
    console.error(
      "BETTER_AUTH_URL (or CLIENT_URL) is not set — JWT verification cannot reach the auth server's JWKS endpoint. Add e.g. BETTER_AUTH_URL=http://localhost:3000 to .env."
    );
    return null;
  }

  let payload;

  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: EXPECTED_ISSUER || undefined,
      audience: EXPECTED_AUDIENCE || undefined,
      algorithms: ALLOWED_ALGORITHMS,
      // Tolerate tiny clock drift between the app and API servers.
      clockTolerance: 5,
    }));
  } catch {
    // Signature/expiry/kid/iss/aud/alg failures are all auth failures, not
    // server errors — per the shared 401 contract these become 401s and
    // never leak why.
    return null;
  }

  const userId = typeof payload?.sub === "string" ? payload.sub : "";
  if (!userId) return null;

  // The @better-auth/mongo-adapter stores ids as BSON ObjectIds (session
  // rows reference users the same way the session-cookie path relies on),
  // while a JWT payload's "sub" is always a string. Match both encodings so
  // lookups work whatever form Better Auth persists for a given deployment.
  const orFilters = [{ _id: userId }];
  if (ObjectId.isValid(userId)) orFilters.push({ _id: new ObjectId(userId) });

  // Identity comes from the shared `user` collection (Better Auth's own
  // documents), never from client-sent data. The verified "sub" claim picks
  // the row; name/email are read fresh so a renamed/deleted user cannot
  // keep stale claims working inside the token's lifetime.
  const user = await getDb().collection("user").findOne(
    { $or: orFilters },
    { projection: { email: 1, name: 1 } }
  );

  if (!user || !user.email) return null;

  return { id: String(user._id), email: user.email, name: user.name || "" };
}
