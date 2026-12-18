export { xEmbedPlugin } from './plugin.js';
export { xEmbedPlugin as default } from './plugin.js';
export { handleXEmbedComponent, handleXEmbedMessage, type XEmbedDependencies } from './plugin.js';
export { xEmbedManifest } from './manifest.js';
export {
  DEFAULT_X_EMBED_CONFIG,
  MAX_EMBEDS_PER_MESSAGE,
  MIN_EMBEDS_PER_MESSAGE,
  isChannelAllowed,
  normalizeXEmbedConfig,
} from './config.js';
export type { XEmbedConfig } from './config.js';
export { extractTweetRefs, parseTweetUrl } from './extract.js';
export type { TweetRef } from './extract.js';
export {
  DEFAULT_FETCH_TIMEOUT_MS,
  fetchTweet,
  normalizeFxTweet,
  normalizeVxTweet,
} from './service.js';
export type {
  FetchLike,
  FetchResponseLike,
  FetchTweetOptions,
  TweetData,
  TweetMedia,
} from './service.js';
export {
  DELETE_BUTTON_CUSTOM_ID_PREFIX,
  MAX_EMBED_IMAGES,
  X_EMBED_COLOR,
  buildDeleteButtonRow,
  buildFooterText,
  buildTweetEmbeds,
  canDeleteExpansion,
  formatCount,
  parseDeleteButtonCustomId,
} from './embed.js';
export type { DiscordActionRowPayload, DiscordEmbedPayload } from './embed.js';
