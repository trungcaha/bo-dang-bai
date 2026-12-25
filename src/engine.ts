// Contract handlers: turns HTTP requests from MUSE into calls on the Postiz
// providers. Keeps no channel data: MUSE sends tokens with every request.
import type { Config } from './config';
import type { Routes } from './app';
import { CATALOG, CatalogEntry, missingEnv } from './catalog';
import { createProviders } from './providers';
import { ContractError, fromProviderError } from './errors';
import { escapeHtml, sendHtml, sendJson } from './http-util';
import { AuthResult, AuthStates } from './auth-states';
import { legalPage, loginDonePage, loginFailedPage, loginInvalidPage } from './pages';
import { MediaStore } from './media';
import { runPost } from './post-loop';
import type { ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';

export class Engine {
  private readonly providers: Map<string, any>;
  private readonly entries = new Map<string, CatalogEntry>(CATALOG.map((e) => [e.identifier, e]));
  private readonly states: AuthStates;
  private readonly media: MediaStore;

  constructor(
    private readonly cfg: Config,
    private readonly env: NodeJS.ProcessEnv
  ) {
    this.states = new AuthStates(cfg.stateTtlMs);
    this.media = new MediaStore(cfg.mediaRoot, cfg.mediaTtlMs);
    this.providers = createProviders();
    for (const e of CATALOG) {
      if (!this.providers.has(e.identifier)) throw new Error(`provider ${e.identifier} did not load`);
    }
  }

  get providerCount() {
    return this.providers.size;
  }

  routes(): Routes {
    return {
      public: {
        '/health': (_req, res) =>
          sendJson(res, 200, { ok: true, service: 'bo-dang-bai', contract: 1, healthToken: this.cfg.healthToken }),
        '/integrations/social/': (_req, res, url) => this.loginCallback(res, url),
        '/media/': (req, res, url) => this.media.serve(req, res, url),
        '/privacy': (_req, res) => sendHtml(res, 200, legalPage('privacy', this.shop())),
        '/terms': (_req, res) => sendHtml(res, 200, legalPage('terms', this.shop())),
        '/data-deletion': (_req, res) => sendHtml(res, 200, legalPage('data-deletion', this.shop())),
      },
      control: {
        'GET /providers': () => this.listProviders(),
        'POST /auth-url': (b) => this.authUrl(b),
        'GET /auth-result': async (q) => this.authResult(q),
        'POST /authenticate': (b) => this.authenticate(b),
        'POST /telegram-info': () => this.telegramInfo(),
        'POST /telegram-updates': (b) => this.telegramUpdates(b),
        'POST /pages': (b) => this.pages(b),
        'POST /page-info': (b) => this.pageInfo(b),
        'POST /refresh': (b) => this.refresh(b),
        'POST /tool': (b) => this.callTool(b),
        'POST /post': (b) => this.post(b),
        'POST /analytics': (b) => this.analytics(b),
        'POST /post-analytics': (b) => this.postAnalytics(b),
      },
    };
  }

  // ---- helpers --------------------------------------------------------------
  private shop() {
    return { shopName: this.cfg.shopName, contactEmail: this.cfg.contactEmail, publicUrl: this.cfg.publicUrl };
  }

  private entry(body: any): { entry: CatalogEntry; provider: any } {
    const id = body?.provider;
    if (!id || typeof id !== 'string') throw new ContractError('invalid-request', 'provider is required');
    const entry = this.entries.get(id);
    if (!entry) throw new ContractError('not-found', `Unknown provider ${id}`);
    return { entry, provider: this.providers.get(id) };
  }

  private requireKeys(entry: CatalogEntry) {
    const missing = missingEnv(entry, this.env, this.cfg.publicUrl);
    if (missing.length) throw new ContractError('missing-app', 'App keys are missing', { missingEnv: missing });
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw fromProviderError(err);
    }
  }

  // ---- §4 connect channels ---------------------------------------------------
  async listProviders() {
    const providers = [];
    for (const entry of CATALOG) {
      const p = this.providers.get(entry.identifier);
      const missing = missingEnv(entry, this.env, this.cfg.publicUrl);
      const rawTools: any[] = Reflect.getMetadata('custom:tool', Object.getPrototypeOf(p)) || [];
      const seenTools = new Set<string>();
      const tools = [];
      for (const m of rawTools) {
        const methodName = String(m?.methodName ?? '');
        if (!methodName || seenTools.has(methodName)) continue;
        seenTools.add(methodName);
        tools.push({
          methodName,
          description: String(m?.description ?? ''),
          dataSchema: Array.isArray(m?.dataSchema) ? m.dataSchema : [],
        });
      }
      providers.push({
        identifier: entry.identifier,
        name: p.name,
        kind: entry.kind,
        isBetweenSteps: !!p.isBetweenSteps,
        refreshCron: !!p.refreshCron,
        tools,
        customFields: typeof p.customFields === 'function' ? await p.customFields() : null,
        ready: missing.length === 0,
        missingEnv: missing,
      });
    }
    return { providers };
  }

  async authUrl(body: any) {
    const { entry, provider } = this.entry(body);
    if (entry.kind !== 'oauth') throw new ContractError('invalid-request', `${entry.identifier} does not use OAuth`);
    this.requireKeys(entry);
    const out = await this.call(() => provider.generateAuthUrl());
    if (!out?.state || !out?.url) throw new ContractError('retry', 'The platform did not return a login link');
    this.states.issue(String(out.state), entry.identifier, String(out.codeVerifier ?? ''));
    return { url: out.url, state: String(out.state), codeVerifier: String(out.codeVerifier ?? '') };
  }

  /** GET /integrations/social/<identifier> on the public address. */
  async loginCallback(res: ServerResponse, url: URL) {
    const identifier = decodeURIComponent(url.pathname.slice('/integrations/social/'.length));
    const q = url.searchParams;
    // X (OAuth 1.0a) returns oauth_token / oauth_verifier, like Postiz's frontend maps them.
    const state = identifier === 'x' ? q.get('oauth_token') || q.get('state') || '' : q.get('state') || '';
    const code = identifier === 'x' ? q.get('oauth_verifier') || '' : q.get('code') || '';

    const taken = this.entries.has(identifier) ? this.states.consume(state, identifier) : null;
    if (!taken) return sendHtml(res, 400, loginInvalidPage());

    let result: AuthResult;
    const denied = q.get('error') || q.get('denied');
    if (denied || !code) {
      const message = q.get('error_description') || q.get('error_reason') || denied || 'Login was cancelled';
      result = { status: 'error', provider: identifier, error: { kind: 'bad-body', message } };
    } else {
      try {
        const out = await this.providers.get(identifier).authenticate({ code, codeVerifier: taken.codeVerifier });
        if (typeof out === 'string') throw new ContractError('bad-body', out);
        result = { status: 'done', provider: identifier, token: toTokenDetails(out) };
      } catch (err) {
        const ce = fromProviderError(err);
        result = { status: 'error', provider: identifier, error: { kind: ce.kind, message: ce.message } };
      }
    }
    this.states.finish(state, result);
    sendHtml(res, 200, result.status === 'done' ? loginDonePage() : loginFailedPage());
  }

  /** POST /authenticate for form / bot / cookie platforms. */
  async authenticate(body: any) {
    const { entry, provider } = this.entry(body);
    if (entry.kind === 'oauth') throw new ContractError('invalid-request', 'Use /auth-url for OAuth platforms');
    this.requireKeys(entry);
    const fields = body?.fields && typeof body.fields === 'object' ? body.fields : {};

    let code: string;
    if (entry.kind === 'form') {
      const defs: any[] = (await provider.customFields?.()) || [];
      for (const f of defs) {
        const value = String(fields[f.key] ?? '');
        if (!value.trim() || !regexFrom(f.validation).test(value)) {
          throw new ContractError('bad-body', `Invalid ${f.label || f.key}`);
        }
      }
      code = Buffer.from(JSON.stringify(Object.fromEntries(defs.map((f) => [f.key, String(fields[f.key])])))).toString('base64');
    } else if (entry.kind === 'cookie') {
      const names: string[] = (provider.extensionCookies || []).map((c: any) => c.name);
      const missing = names.filter((n) => !String(fields[n] ?? '').trim());
      if (missing.length) throw new ContractError('bad-body', `Missing required cookies: ${missing.join(', ')}`);
      code = Buffer.from(JSON.stringify(Object.fromEntries(names.map((n) => [n, String(fields[n])])))).toString('base64');
    } else {
      const chatId = String(fields.chatId ?? '').trim();
      code = chatId || (await this.telegramChatId(provider, String(fields.code ?? '').trim()));
    }

    const out = await this.call(() => provider.authenticate({ code, codeVerifier: '' }));
    if (typeof out === 'string') throw new ContractError('bad-body', out);
    return toTokenDetails(out);
  }

  /** Gets Telegram bot identity via Bot API `getMe` so UI shows `@botUsername` like Postiz. */
  async telegramInfo() {
    const { entry } = this.entry({ provider: 'telegram' });
    this.requireKeys(entry);
    let resp: Response;
    let data: any;
    try {
      resp = await fetch(`https://api.telegram.org/bot${this.env.TELEGRAM_TOKEN}/getMe`);
      data = await resp.json();
    } catch {
      // Network hiccups must not block displaying the manual /connect <code> fallback.
      return { id: '', username: '', name: '' };
    }
    if (data?.ok && data?.result) {
      return {
        id: String(data.result.id ?? ''),
        username: String(data.result.username ?? ''),
        name: String(data.result.first_name ?? ''),
      };
    }
    if (resp.status === 401 || resp.status === 404 || data?.error_code === 401 || data?.error_code === 404) {
      throw new ContractError('bad-body', String(data?.description || 'Invalid Telegram bot token'));
    }
    return { id: '', username: '', name: '' };
  }

  /**
   * Single non-blocking Telegram `getBotId` poll (Postiz 2s polling contract).
   */
  async telegramUpdates(body: any) {
    const { entry, provider } = this.entry({ provider: 'telegram' });
    this.requireKeys(entry);
    const word = String(body?.word ?? '').trim();
    if (!word) throw new ContractError('bad-body', 'The connect code is required');
    const rawOffset = body?.offset;
    const offset =
      rawOffset !== undefined && rawOffset !== null && rawOffset !== '' && Number.isFinite(Number(rawOffset))
        ? Number(rawOffset)
        : undefined;
    const runGetBotId = () => provider.getBotId({ word, ...(offset !== undefined ? { id: offset } : {}) });
    let r: any;
    try {
      r = await runGetBotId();
    } catch (err: any) {
      if (!/ETELEGRAM:\s*409\b/i.test(String(err?.message || ''))) {
        throw fromProviderError(err);
      }
      await fetch(`https://api.telegram.org/bot${this.env.TELEGRAM_TOKEN}/deleteWebhook`).catch(() => {});
      r = await this.call(runGetBotId);
    }
    if (r?.chatId) return { status: 'matched', chatId: String(r.chatId) };
    return {
      status: 'pending',
      ...(r?.lastChatId ? { lastChatId: Number(r.lastChatId) } : {}),
    };
  }

  /**
   * Telegram (Postiz flow): the customer posts `/connect <code>` in the
   * channel where the bot is admin; the bot's updates reveal the chat id.
   */
  private async telegramChatId(provider: any, word: string): Promise<string> {
    if (!word) throw new ContractError('bad-body', 'The connect code is required');
    let offset: number | undefined;
    for (let i = 0; i < 10; i++) {
      const r: any = await this.call(() => provider.getBotId({ id: offset, word }));
      if (r?.chatId) return String(r.chatId);
      if (!r?.lastChatId || r.lastChatId === offset) break;
      offset = r.lastChatId;
    }
    throw new ContractError('bad-body', `The bot has not seen "/connect ${word}" in a channel where it is admin`);
  }

  private async listStepPages(provider: any, accessToken: string): Promise<any[]> {
    if (typeof provider.pages === 'function') {
      return (await this.call(() => provider.pages(accessToken))) || [];
    }
    if (typeof provider.companies === 'function') {
      return (await this.call(() => provider.companies(accessToken))) || [];
    }
    return [];
  }

  private betweenSteps(body: any) {
    const picked = this.entry(body);
    const hasStepPages =
      typeof picked.provider.pages === 'function' || typeof picked.provider.companies === 'function';
    if (!hasStepPages || !picked.provider.isBetweenSteps) {
      throw new ContractError('invalid-request', `${picked.entry.identifier} has no page selection`);
    }
    const accessToken = body?.accessToken;
    if (!accessToken || typeof accessToken !== 'string') throw new ContractError('invalid-request', 'accessToken is required');
    return { ...picked, accessToken };
  }

  async pages(body: any) {
    const { provider, accessToken } = this.betweenSteps(body);
    const raw: any[] = await this.listStepPages(provider, accessToken);
    return {
      pages: raw.map((p) => ({
        id: String(p.id),
        name: String(p.name ?? ''),
        username: String(p.username ?? ''),
        picture: (typeof p.picture === 'string' ? p.picture : p.picture?.data?.url) || '',
      })),
    };
  }

  async pageInfo(body: any) {
    const { provider, accessToken } = this.betweenSteps(body);
    const id = body?.page?.id;
    if (!id) throw new ContractError('invalid-request', 'page.id is required');
    // Stateless: list the account's pages again and pass the platform's own
    // page object (each provider expects different fields of it).
    const raw: any[] = await this.listStepPages(provider, accessToken);
    const page = raw.find((p) => String(p.id) === String(id));
    if (!page) throw new ContractError('bad-body', `Page ${id} is not in this account`);
    const info: any = await this.call(() =>
      provider.fetchPageInformation(accessToken, { ...page, id: String(page.id), page: String(page.id) })
    );
    return toTokenDetails({ ...info, accessToken: info?.access_token ?? info?.accessToken });
  }

  async refresh(body: any) {
    const { provider } = this.entry(body);
    const rt = body?.refreshToken;
    if (!rt || typeof rt !== 'string') throw new ContractError('refresh-token', 'No refresh token');
    let out: any;
    try {
      out = await provider.refreshToken(rt);
    } catch (err) {
      const ce = fromProviderError(err);
      // A network failure is worth retrying; anything else means log in again.
      if (ce.kind === 'retry' && isNetworkError(err)) throw ce;
      throw new ContractError('refresh-token', ce.message);
    }
    if (!out?.accessToken) throw new ContractError('refresh-token', 'This platform cannot refresh the token, log in again');
    return toTokenDetails(out);
  }

  // ---- §5 post and statistics -----------------------------------------------
  private integration(body: any, entry: CatalogEntry) {
    const i = body?.integration;
    if (!i || typeof i !== 'object') throw new ContractError('invalid-request', 'integration is required');
    if (!i.accessToken || typeof i.accessToken !== 'string') throw new ContractError('refresh-token', 'Missing access token');
    const id = String(i.id ?? '');
    let customInstanceDetails: string | null =
      typeof i.customInstanceDetails === 'string' && i.customInstanceDetails
        ? i.customInstanceDetails
        : entry.kind === 'cookie'
        ? i.accessToken
        : null;
    if (entry.kind === 'cookie' && customInstanceDetails && customInstanceDetails.trim().startsWith('{')) {
      customInstanceDetails = AuthService.fixedEncryption(customInstanceDetails.trim());
    }
    // The Postiz `Integration` row the providers expect, built from what MUSE keeps.
    return {
      id,
      internalId: id,
      providerIdentifier: entry.identifier,
      name: String(i.profile ?? ''),
      picture: '',
      token: i.accessToken,
      refreshToken: i.refreshToken ?? '',
      profile: i.profile ?? '',
      // Skool keeps its encrypted cookies in customInstanceDetails; encrypt raw legacy JSON if passed.
      customInstanceDetails,
      additionalSettings:
        typeof i.additionalSettings === 'string' && i.additionalSettings ? i.additionalSettings : '[]',
    };
  }

  /** Invokes a @Tool or @DashboardFunction method on a provider for composer dropdowns. */
  async callTool(body: any) {
    const { entry, provider } = this.entry(body);
    const method = String(body?.method ?? '').trim();
    if (!method) throw new ContractError('invalid-request', 'method is required');
    this.requireKeys(entry);
    const proto = Object.getPrototypeOf(provider);
    const tools: any[] = Reflect.getMetadata('custom:tool', proto) || [];
    const allowed =
      tools.some((t) => String(t?.methodName) === method) ||
      !!Reflect.getMetadata('custom:dashboard_function', proto, method);
    if (!allowed || typeof provider[method] !== 'function') {
      throw new ContractError('not-found', `Unknown tool ${entry.identifier}.${method}`);
    }
    const integration = this.integration(body, entry);
    const data = body?.data && typeof body.data === 'object' ? body.data : {};
    const output = await this.call(() => provider[method](integration.token, data, integration.internalId, integration));
    return { output: output ?? [] };
  }

  async post(body: any) {
    const { entry, provider } = this.entry(body);
    const integration = this.integration(body, entry);
    const p = body?.post;
    if (!p || typeof p !== 'object') throw new ContractError('invalid-request', 'post is required');
    if (p.media !== undefined && !Array.isArray(p.media)) throw new ContractError('invalid-request', 'post.media must be a list');
    this.requireKeys(entry);
    if (entry.pull && !this.cfg.publicUrl) {
      throw new ContractError('missing-app', 'The public address is required for this platform', { missingEnv: ['FRONTEND_URL'] });
    }

    const codes: string[] = [];
    // Local file -> path the provider gets: the real local path, or a public
    // temp link for platforms that pull the file.
    const place = (path: unknown, pull: boolean) => {
      const real = this.media.inside(String(path ?? ''));
      if (!real) throw new ContractError('bad-body', 'Media file is outside the MUSE video folder or does not exist');
      if (!pull) return real.replace(/\\/g, '/');
      const code = this.media.issue(real);
      codes.push(code);
      return `${this.cfg.publicUrl}/media/${code}`;
    };

    try {
      const media = (p.media || []).map((m: any) => {
        if (!m || typeof m !== 'object') throw new ContractError('invalid-request', 'post.media items must be objects');
        const out: any = { type: m.type === 'image' ? 'image' : 'video', path: place(m.path, entry.pull) };
        if (m.alt) out.alt = String(m.alt);
        if (m.thumbnail) out.thumbnail = place(m.thumbnail, entry.pull);
        if (typeof m.thumbnailTimestamp === 'number') out.thumbnailTimestamp = m.thumbnailTimestamp;
        return out;
      });
      // Files inside settings (YouTube thumbnail, WordPress featured image...).
      // WordPress downloads its featured image by URL.
      const settings = mapPaths(
        p.settings && typeof p.settings === 'object' ? p.settings : {},
        (path) => place(path, entry.pull || entry.identifier === 'wordpress')
      );

      await this.validateSettings(provider, settings);
      const validity = await this.call(() =>
        provider.checkValidity([media.map((m: any) => ({ path: m.path, thumbnail: m.thumbnail, alt: m.alt }))], settings, [])
      );
      if (typeof validity === 'string') throw new ContractError('bad-body', validity);

      const message = String(p.message ?? '');
      const details = [
        {
          id: `bdb-${randomBytes(6).toString('hex')}`,
          message: provider.editor === 'html' ? toHtml(message) : message,
          settings,
          media,
        },
      ];
      let out;
      try {
        out = await runPost(provider, integration.internalId, integration.token, details, integration, {
          pollMs: this.cfg.pollMs,
          timeoutMs: this.cfg.postTimeoutMs,
        });
      } catch (err) {
        throw fromProviderError(err, { duringPost: true });
      }
      return { ...out, status: 'completed' };
    } finally {
      for (const c of codes) this.media.revoke(c);
    }
  }

  private async validateSettings(provider: any, settings: any) {
    if (!provider.dto) return;
    const instance = plainToInstance(provider.dto, settings);
    const errors = await validate(instance as object, { forbidUnknownValues: false });
    if (errors.length) throw new ContractError('bad-body', flattenValidation(errors).join('; '));
  }

  private days(body: any) {
    const d = Number(body?.days ?? 7);
    if (!Number.isFinite(d) || d <= 0 || d > 366) throw new ContractError('invalid-request', 'days must be 1..366');
    return Math.round(d);
  }

  async analytics(body: any) {
    const { entry, provider } = this.entry(body);
    const integration = this.integration(body, entry);
    const days = this.days(body);
    if (typeof provider.analytics !== 'function') return { analytics: [] };
    const out = await this.call(() => provider.analytics(integration.internalId, integration.token, days));
    return { analytics: normalizeAnalytics(out) };
  }

  async postAnalytics(body: any) {
    const { entry, provider } = this.entry(body);
    const integration = this.integration(body, entry);
    const days = this.days(body);
    const postId = body?.postId;
    if (!postId) throw new ContractError('invalid-request', 'postId is required');
    if (typeof provider.postAnalytics !== 'function') return { analytics: [] };
    const out = await this.call(() => provider.postAnalytics(integration.internalId, integration.token, String(postId), days));
    return { analytics: normalizeAnalytics(out) };
  }

  authResult(query: any) {
    const r = this.states.take(String(query?.state || ''));
    if (!r) throw new ContractError('not-found', 'Unknown state');
    return r;
  }
}

/** Replaces every `{path: <local file>}` object inside settings. URLs are left alone. */
function mapPaths(value: any, place: (path: string) => string): any {
  if (Array.isArray(value)) return value.map((v) => mapPaths(v, place));
  if (!value || typeof value !== 'object') return value;
  const out: any = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = k === 'path' && typeof v === 'string' && v && !/^https?:\/\//i.test(v) ? place(v) : mapPaths(v, place);
  }
  return out;
}

function flattenValidation(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((e) => {
    const name = prefix ? `${prefix}.${e.property}` : e.property;
    const own = Object.values(e.constraints || {}).map((m) => (m.startsWith(e.property) ? `${prefix ? prefix + '.' : ''}${m}` : `${name}: ${m}`));
    return [...own, ...flattenValidation(e.children || [], name)];
  });
}

/** MUSE sends plain text; providers with the 'html' editor expect Postiz editor HTML. */
function toHtml(text: string) {
  if (!text) return '';
  return text
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

function normalizeAnalytics(list: any): any[] {
  if (!Array.isArray(list)) return [];
  return list.map((a) => ({
    label: String(a?.label ?? ''),
    percentageChange: Number(a?.percentageChange ?? 0) || 0,
    data: (Array.isArray(a?.data) ? a.data : []).map((d: any) => ({ date: String(d?.date ?? ''), total: String(d?.total ?? '0') })),
  }));
}

/** customFields validation strings look like "/^https?:\/\/.+$/". */
function regexFrom(src: string): RegExp {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(String(src || ''));
  try {
    return m ? new RegExp(m[1], m[2]) : /.+/;
  } catch {
    return /.+/;
  }
}

function isNetworkError(err: any) {
  const code = err?.code || err?.cause?.code || '';
  return /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|ECONNRESET/.test(String(code)) || err?.message === 'fetch failed';
}

/** Postiz AuthTokenDetails -> contract AuthTokenDetails (no extra fields). */
export function toTokenDetails(t: any) {
  const picture = typeof t?.picture === 'string' ? t.picture : t?.picture?.data?.url;
  const out: Record<string, unknown> = {
    id: String(t?.id ?? ''),
    name: String(t?.name ?? ''),
    username: String(t?.username ?? ''),
    accessToken: String(t?.accessToken ?? t?.access_token ?? ''),
  };
  if (picture) out.picture = picture;
  if (t?.refreshToken) out.refreshToken = String(t.refreshToken);
  if (typeof t?.expiresIn === 'number' && t.expiresIn > 0) out.expiresIn = t.expiresIn;
  if (Array.isArray(t?.additionalSettings) && t.additionalSettings.length) {
    out.additionalSettings = JSON.stringify(t.additionalSettings);
  } else if (typeof t?.additionalSettings === 'string' && t.additionalSettings) {
    out.additionalSettings = t.additionalSettings;
  }
  return out;
}
