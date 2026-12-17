// Request discipline: what a request must not carry, whatever route it takes.
//
// The mixnet hides who sends a request. It cannot hide what the request says about the sender:
// an API key, a cookie or a keyed RPC URL names the account at the destination whatever the
// path. These checks find such tokens. Findings name the token's kind and location, never its value.

/** Query parameter names that carry credentials (compared case-insensitively). */
const TOKEN_PARAMS = new Set(['key', 'apikey', 'api_key', 'api-key', 'token', 'access_token', 'auth', 'secret', 'password', 'x-api-key']);
/** Request headers that carry credentials or session identity. */
const TOKEN_HEADERS = new Set(['authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'x-auth-token', 'cookie']);
/** A long opaque path segment, like the key in https://rpc.example/v2/<key>. */
const OPAQUE_SEGMENT_MIN = 24;

/**
 * One User-Agent for every request Ripyu sends: the exact default that mix-fetch 3.1.2 injects,
 * so Ripyu's requests look like every other mix-fetch client's instead of carrying an app tag.
 */
export const GENERIC_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** @param {string} scheme */
export function plaintextReason(scheme) {
  if (scheme === 'http') return 'plaintext http:// is readable at the mixnet exit; use https://';
  if (scheme === 'ws') return 'plaintext ws:// is readable at the exit; use wss://';
  return null;
}

/** @param {string} seg */
function looksLikeKey(seg) {
  if (seg.length < OPAQUE_SEGMENT_MIN) return false;
  if (/^(0x)?[0-9a-fA-F]+$/.test(seg)) return true; // long hex
  return /^[A-Za-z0-9_-]+$/.test(seg) && /[0-9]/.test(seg) && /[A-Za-z]/.test(seg); // base64url/base58-ish
}

/** @param {unknown} headers Headers | [k,v][] | Record<string,string> | undefined */
function headerNames(headers) {
  if (!headers) return [];
  if (typeof headers.keys === 'function' && typeof headers.get === 'function') return [...headers.keys()];
  if (Array.isArray(headers)) return headers.map(([k]) => String(k));
  return Object.keys(headers);
}

/**
 * @param {URL | null} url
 * @param {unknown} headers
 * @returns {string[]} findings, e.g. ["query parameter \"apikey\"", "header \"authorization\""]
 */
export function identityTokens(url, headers) {
  const found = [];
  if (url) {
    if (url.username || url.password) found.push('credentials in URL userinfo');
    for (const name of url.searchParams.keys()) if (TOKEN_PARAMS.has(name.toLowerCase())) found.push(`query parameter "${name}"`);
    url.pathname.split('/').forEach((seg, i) => {
      if (looksLikeKey(seg)) found.push(`opaque path segment #${i} (${seg.length} chars)`);
    });
  }
  for (const name of headerNames(headers)) if (TOKEN_HEADERS.has(name.toLowerCase())) found.push(`header "${name.toLowerCase()}"`);
  return found;
}
