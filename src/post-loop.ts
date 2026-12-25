// The Postiz post workflow without Temporal: postPending, then
// checkPostStatus (poll while `pending`) and finalizePost until `completed`.
// Providers without postPending publish with post() in one call.
import { ContractError, fromProviderError } from './errors';

export type Published = { postId: string; releaseURL: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runPost(
  provider: any,
  id: string,
  accessToken: string,
  details: any[],
  integration: any,
  opts: { pollMs: number; timeoutMs: number }
): Promise<Published> {
  if (typeof provider.postPending !== 'function') {
    const [out] = (await provider.post(id, accessToken, details, integration)) || [];
    return done(out);
  }

  const [first] = (await provider.postPending(id, accessToken, details, integration)) || [];
  if (first?.status !== 'pending') return done(first);

  const started = Date.now();
  let pendingData = first.pendingData;
  for (;;) {
    if (Date.now() - started > opts.timeoutMs) {
      throw new ContractError('uncertain', 'The platform is still processing the post, check the channel before posting again');
    }
    try {
      const check = await provider.checkPostStatus(accessToken, pendingData, integration);
      if (check.status === 'completed') return done(check);
      if (check.status === 'pending') {
        pendingData = check.pendingData;
        await sleep(opts.pollMs);
        continue;
      }
      // ready: run the remaining mutations, then let checkPostStatus witness them
      const fin = await provider.finalizePost(accessToken, check.pendingData, integration);
      if (fin.status === 'completed') return done(fin);
      pendingData = fin.pendingData;
    } catch (err) {
      const ce = fromProviderError(err, { duringPost: true });
      throw ce.kind === 'retry' ? new ContractError('uncertain', ce.message, ce.extra) : ce;
    }
  }
}

function done(out: any): Published {
  const postId = String(out?.postId ?? '');
  const releaseURL = String(out?.releaseURL ?? '');
  if (!out || (!postId && !releaseURL)) {
    throw new ContractError('uncertain', 'The platform did not confirm the post');
  }
  return { postId, releaseURL };
}
