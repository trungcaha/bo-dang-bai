// OPTIONAL slim replacement for 'googleapis' (build with SLIM_GOOGLE=1).
// The 16 providers only use google.auth.OAuth2, google.youtube,
// google.oauth2 and google.youtubeAnalytics. The full 'googleapis' package
// loads ~300 API clients (105 MB on disk, ~80 MB RAM); the per-API packages
// expose the same classes. Postiz source is untouched: this is a bundler alias.
import { youtube, auth } from '@googleapis/youtube';
import { oauth2 } from '@googleapis/oauth2';
import { youtubeAnalytics } from '@googleapis/youtubeanalytics';

export const google = {
  auth,
  youtube,
  oauth2,
  youtubeAnalytics,
};
