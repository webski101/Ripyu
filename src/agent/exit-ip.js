// The first request of every run: which IP does the far end see? It must be the mixnet exit.
// A read-only GET, so one retry in the same tunnel is safe; a first failure is returned, not hidden.

/**
 * @param {(url: string, init?: RequestInit) => Promise<Response>} mixFetch
 * @param {string} url an IP echo that answers {"ip": "..."}
 * @param {(m: string) => void} log
 */
export async function exitIpCheck(mixFetch, url, log, attempts = 2) {
  const failures = [];
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await mixFetch(url, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const exitIp = (await res.json()).ip; // the mixnet exit's IP: shown in full, it is not ours
      return failures.length ? { exitIp, attempts: attempt, failures } : { exitIp };
    } catch (e) {
      failures.push(`${e.name}: ${e.message}`);
      if (attempt >= attempts) throw e;
      log(`[retry] mixnet.exit-ip: attempt ${attempt} failed (${e.name}: ${e.message}); trying once more`);
    }
  }
}
