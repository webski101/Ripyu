// ripyu.flows.json -> frozen decision table.
//
// A manifest entry:
//   { id, purpose, match: { scheme, host, port, caller? }, route: "mixnet" | "clearnet-exception",
//     justification, identityLinked: false, profiles? }
//
// The compiler refuses anything that would make the guard's answer vague: wildcard or pattern
// hosts, plaintext schemes, clearnet or identity-linked flows without a written justification,
// duplicate ids, and two flows that claim the same destination for the same route and profile.
// A manifest that fails to compile stops the process: the guard fails closed.

export const SCHEMES = Object.freeze(['https', 'wss', 'dns']);
export const ROUTES = Object.freeze(['mixnet', 'clearnet-exception']);
export const PROFILES = Object.freeze(['agent', 'report', 'leaks', 'dashboard']);
const PLAINTEXT = new Set(['http', 'ws']);
const MIN_JUSTIFICATION = 20;
const ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
// RFC 1123 labels, lowercase, at least one dot; or an IPv4 literal. No wildcards, no patterns.
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const CALLER_RE = /^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/;

export class ManifestError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(`ripyu.flows.json rejected:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ManifestError';
    this.problems = problems;
  }
}

/** Key for a destination: scheme://host:port */
export const destKey = (scheme, host, port) => `${scheme}://${host}:${port}`;

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const hasText = (s) => typeof s === 'string' && s.trim().length >= MIN_JUSTIFICATION;

/**
 * @param {unknown} manifest parsed ripyu.flows.json
 * @returns {Readonly<{ flows: ReadonlyArray<object>, byId: Readonly<Record<string, object>>, table: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<object>>>>> }>}
 *   table[profile][destKey] = flows (at most one per route)
 */
export function compileManifest(manifest) {
  const problems = [];
  if (!Array.isArray(manifest) || manifest.length === 0) throw new ManifestError(['manifest must be a non-empty array of flows']);

  const ids = new Set();
  const flows = [];
  manifest.forEach((raw, i) => {
    const where = `flow #${i}${raw && typeof raw.id === 'string' ? ` (${raw.id})` : ''}`;
    const p = (msg) => problems.push(`${where}: ${msg}`);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return p('must be an object');

    const { id, purpose, match, route, justification, identityLinked = false, profiles } = raw;
    const known = new Set(['id', 'purpose', 'match', 'route', 'justification', 'identityLinked', 'profiles']);
    for (const k of Object.keys(raw)) if (!known.has(k)) p(`unknown field "${k}"`);

    if (typeof id !== 'string' || !ID_RE.test(id)) p('id must be lowercase letters, digits and dashes');
    else if (ids.has(id)) p(`duplicate id "${id}"`);
    else ids.add(id);

    if (typeof purpose !== 'string' || purpose.trim() === '') p('purpose is required');

    if (!match || typeof match !== 'object') return p('match {scheme, host, port} is required');
    for (const k of Object.keys(match)) if (!['scheme', 'host', 'port', 'caller'].includes(k)) p(`unknown match field "${k}"`);
    const { scheme, host, port, caller } = match;

    if (PLAINTEXT.has(scheme)) p(`scheme "${scheme}" is plaintext and readable at the exit; use ${scheme === 'http' ? 'https' : 'wss'}`);
    else if (!SCHEMES.includes(scheme)) p(`scheme must be one of ${SCHEMES.join(', ')}`);

    if (typeof host !== 'string' || host === '') p('host is required');
    else if (/[*?[\]{}()|^$\\]/.test(host)) p(`host "${host}" is a wildcard or pattern; declare exact hosts`);
    else if (host !== host.toLowerCase()) p(`host "${host}" must be lowercase`);
    else if (!HOST_RE.test(host) && !IPV4_RE.test(host)) p(`host "${host}" is not a valid hostname or IPv4 address`);

    if (!Number.isInteger(port) || port < 1 || port > 65535) p('port must be an integer 1-65535');
    if (scheme === 'dns' && port !== 53) p('dns flows use port 53 (the system resolver)');

    if (caller !== undefined && (typeof caller !== 'string' || !CALLER_RE.test(caller))) p('match.caller must be an npm package name');

    if (!ROUTES.includes(route)) p(`route must be one of ${ROUTES.join(', ')}`);
    if (route === 'clearnet-exception' && !hasText(justification)) p(`clearnet-exception needs a justification of at least ${MIN_JUSTIFICATION} characters`);
    if (route === 'mixnet' && scheme !== 'https') p('mixnet flows must be https (Ripyu sends mixnet traffic with mix-fetch only)');
    if (route === 'mixnet' && caller !== undefined) p('match.caller applies to clearnet-exception flows only');

    if (typeof identityLinked !== 'boolean') p('identityLinked must be true or false');
    if (identityLinked === true && !hasText(justification)) p('identity-linked flows need a justification');

    let profs = PROFILES;
    if (profiles !== undefined) {
      if (!Array.isArray(profiles) || profiles.length === 0) p('profiles must be a non-empty array');
      else {
        for (const pr of profiles) if (!PROFILES.includes(pr)) p(`unknown profile "${pr}" (known: ${PROFILES.join(', ')})`);
        if (new Set(profiles).size !== profiles.length) p('profiles has duplicates');
        profs = profiles;
      }
    }

    flows.push({
      id,
      purpose,
      match: caller === undefined ? { scheme, host, port } : { scheme, host, port, caller },
      route,
      justification: justification ?? null,
      identityLinked,
      profiles: [...profs],
    });
  });

  /** @type {Record<string, Record<string, object[]>>} */
  const table = Object.fromEntries(PROFILES.map((pr) => [pr, {}]));
  if (problems.length === 0) {
    for (const f of flows) {
      const key = destKey(f.match.scheme, f.match.host, f.match.port);
      for (const pr of f.profiles) {
        const list = (table[pr][key] ??= []);
        const clash = list.find((g) => g.route === f.route);
        if (clash) problems.push(`flows "${clash.id}" and "${f.id}" both declare ${key} as ${f.route} in profile "${pr}"`);
        list.push(f);
      }
    }
  }
  if (problems.length) throw new ManifestError(problems);

  return deepFreeze({ flows, byId: Object.fromEntries(flows.map((f) => [f.id, f])), table });
}
