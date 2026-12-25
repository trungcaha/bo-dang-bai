// The 16 platforms of the MUSE "Add channel" grid, in Postiz grid order
// (spec, "Phạm vi nền tảng"). What MUSE needs to know that the provider
// classes do not say themselves:
//   kind - how a channel is connected (contract §4)
//   env  - App keys the provider reads from process.env
//   pull - the platform downloads the video from a URL (or the provider
//          itself only reads media from a URL), so the engine hands out
//          FRONTEND_URL/media/<temp code> instead of the local file path.
export type ConnectKind = 'oauth' | 'form' | 'bot' | 'cookie';

export type CatalogEntry = {
  identifier: string;
  kind: ConnectKind;
  env: string[];
  pull: boolean;
};

const FB = ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET'];
const GOOGLE = ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'];
const LINKEDIN = ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'];

export const CATALOG: CatalogEntry[] = [
  { identifier: 'x', kind: 'oauth', env: ['X_API_KEY', 'X_API_SECRET'], pull: false },
  { identifier: 'linkedin', kind: 'oauth', env: LINKEDIN, pull: false },
  { identifier: 'linkedin-page', kind: 'oauth', env: LINKEDIN, pull: false },
  { identifier: 'reddit', kind: 'oauth', env: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'], pull: false },
  { identifier: 'instagram', kind: 'oauth', env: FB, pull: true },
  { identifier: 'instagram-standalone', kind: 'oauth', env: ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET'], pull: true },
  { identifier: 'facebook', kind: 'oauth', env: FB, pull: true },
  { identifier: 'threads', kind: 'oauth', env: ['THREADS_APP_ID', 'THREADS_APP_SECRET'], pull: true },
  { identifier: 'youtube', kind: 'oauth', env: GOOGLE, pull: false },
  // gmb.provider.ts falls back to the YouTube keys: one Google app for both.
  { identifier: 'gmb', kind: 'oauth', env: GOOGLE, pull: true },
  { identifier: 'pinterest', kind: 'oauth', env: ['PINTEREST_CLIENT_ID', 'PINTEREST_CLIENT_SECRET'], pull: true },
  { identifier: 'discord', kind: 'oauth', env: ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_BOT_TOKEN_ID'], pull: false },
  { identifier: 'telegram', kind: 'bot', env: ['TELEGRAM_TOKEN'], pull: false },
  { identifier: 'wordpress', kind: 'form', env: [], pull: false },
  // skool.provider.ts fetch()es item.path, so it needs a URL.
  { identifier: 'skool', kind: 'cookie', env: [], pull: true },
  // tumblr.provider.ts prefixes any non-URL path with FRONTEND_URL.
  { identifier: 'tumblr', kind: 'oauth', env: ['TUMBLR_CLIENT_ID', 'TUMBLR_CLIENT_SECRET'], pull: true },
];

export function missingEnv(entry: CatalogEntry, env: NodeJS.ProcessEnv, publicUrl: string): string[] {
  const missing = entry.env.filter((k) => !env[k]);
  // Same order as the MUSE screens: App keys first, then the public address.
  if (entry.kind === 'oauth' && !missing.length && !publicUrl) return ['FRONTEND_URL'];
  return missing;
}
