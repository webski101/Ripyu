// IP masking for anything that may be committed (rule 6).
//
// Shows the first two IPv4 octets (or first two IPv6 groups), masks the rest, and adds a
// SHA-256 commitment so a judge can verify the full IP when it is disclosed to them.
//
// The commitment is SALTED: sha256(salt + "|" + ip). An unsalted SHA-256 of an IPv4 address
// with its first two octets shown has only 65,536 candidates and is reversed in milliseconds,
// which would publish the IP. The salt lives in .env (RIPYU_IP_SALT) and is handed to a judge
// together with the IP when they want to verify.
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

/** @returns {{ salt: string, ephemeral: boolean }} */
export function ipSalt() {
  const s = process.env.RIPYU_IP_SALT;
  if (s && s.length >= 32) return { salt: s, ephemeral: false };
  return { salt: randomBytes(32).toString('hex'), ephemeral: true };
}

/**
 * @param {string} ip
 * @param {string} salt
 * @returns {{ masked: string, commitment: string, family: number }}
 */
export function maskIp(ip, salt) {
  const family = isIP(ip);
  if (family === 0) throw new Error(`not an IP address: ${JSON.stringify(ip)}`);
  let masked;
  if (family === 4) {
    const [a, b] = ip.split('.');
    masked = `${a}.${b}.x.x`;
  } else {
    const groups = ip.split(':');
    masked = `${groups[0]}:${groups[1]}:x:x:x:x:x:x`;
  }
  const commitment = createHash('sha256').update(`${salt}|${ip}`).digest('hex');
  return { masked, commitment, family };
}
