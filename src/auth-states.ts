// Login states the engine issued (contract §4): one use, expire after the TTL.
// A login result waits here until MUSE fetches it once with /auth-result.
type Issued = { provider: string; codeVerifier: string; expires: number; phase: 'issued' | 'working' };
export type AuthResult =
  | { status: 'done'; provider: string; token: unknown }
  | { status: 'error'; provider: string; error: { kind: string; message: string } };

export class AuthStates {
  private issued = new Map<string, Issued>();
  private results = new Map<string, { result: AuthResult; expires: number }>();

  constructor(private readonly ttlMs: number) {}

  issue(state: string, provider: string, codeVerifier: string) {
    this.sweep();
    this.issued.set(state, { provider, codeVerifier, expires: Date.now() + this.ttlMs, phase: 'issued' });
  }

  /** Takes a state for the callback of `provider`; null if unknown, used, expired or for another platform. */
  consume(state: string, provider: string): { codeVerifier: string } | null {
    this.sweep();
    const s = state ? this.issued.get(state) : undefined;
    if (!s || s.phase !== 'issued' || s.provider !== provider || s.expires <= Date.now()) return null;
    s.phase = 'working';
    return { codeVerifier: s.codeVerifier };
  }

  finish(state: string, result: AuthResult) {
    this.issued.delete(state);
    this.results.set(state, { result, expires: Date.now() + this.ttlMs });
  }

  /** pending while waiting for the callback; the result once; null when unknown. */
  take(state: string): AuthResult | { status: 'pending' } | null {
    this.sweep();
    const r = this.results.get(state);
    if (r) {
      this.results.delete(state);
      return r.result;
    }
    return this.issued.has(state) ? { status: 'pending' } : null;
  }

  private sweep() {
    const now = Date.now();
    for (const [k, v] of this.issued) if (v.expires <= now && v.phase === 'issued') this.issued.delete(k);
    for (const [k, v] of this.results) if (v.expires <= now) this.results.delete(k);
  }
}
