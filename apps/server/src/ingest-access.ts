import { createHash, timingSafeEqual } from 'node:crypto';

/** The project key remains a routing identifier. Only opted-in projects require proof. */
export function ingestAccess(raw: string | undefined) {
  const digests = new Map<string, Buffer>();
  if (raw !== undefined) {
    try {
      const entries = JSON.parse(raw);
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error();
      for (const [key, digest] of Object.entries(entries)) {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(key) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
          throw new Error();
        }
        digests.set(key, Buffer.from(digest, 'hex'));
      }
      if (!digests.size) throw new Error();
    } catch {
      // A malformed secret configuration must neither leak nor disable enforcement.
      throw new Error('Invalid HEALTHGUARD_INGEST_KEY_HASHES');
    }
  }
  return (key: string, supplied: string | string[] | undefined) => {
    const expected = digests.get(key);
    if (!expected) return true;
    if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)) return false;
    return timingSafeEqual(expected, createHash('sha256').update(supplied, 'ascii').digest());
  };
}
