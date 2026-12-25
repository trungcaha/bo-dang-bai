// Instantiates the 16 Postiz providers (files under postiz/, unchanged).
import 'reflect-metadata';
import { XProvider } from '@gitroom/nestjs-libraries/integrations/social/x.provider';
import { LinkedinProvider } from '@gitroom/nestjs-libraries/integrations/social/linkedin.provider';
import { LinkedinPageProvider } from '@gitroom/nestjs-libraries/integrations/social/linkedin.page.provider';
import { RedditProvider } from '@gitroom/nestjs-libraries/integrations/social/reddit.provider';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { ThreadsProvider } from '@gitroom/nestjs-libraries/integrations/social/threads.provider';
import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { GmbProvider } from '@gitroom/nestjs-libraries/integrations/social/gmb.provider';
import { PinterestProvider } from '@gitroom/nestjs-libraries/integrations/social/pinterest.provider';
import { DiscordProvider } from '@gitroom/nestjs-libraries/integrations/social/discord.provider';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import { WordpressProvider } from '@gitroom/nestjs-libraries/integrations/social/wordpress.provider';
import { SkoolProvider } from '@gitroom/nestjs-libraries/integrations/social/skool.provider';
import { TumblrProvider } from '@gitroom/nestjs-libraries/integrations/social/tumblr.provider';

export function createProviders(): Map<string, any> {
  const list: any[] = [
    new XProvider(),
    new LinkedinProvider(),
    new LinkedinPageProvider(),
    new RedditProvider(),
    new InstagramProvider(),
    new InstagramStandaloneProvider(),
    new FacebookProvider(),
    new ThreadsProvider(),
    new YoutubeProvider(),
    new GmbProvider(),
    new PinterestProvider(),
    new DiscordProvider(),
    new TelegramProvider(),
    new WordpressProvider(),
    new SkoolProvider(),
    new TumblrProvider(),
  ];
  return new Map(list.map((p) => [p.identifier, p]));
}
