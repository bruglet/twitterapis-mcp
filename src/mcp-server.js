import { z } from "zod";
import { PLAYBOOKS } from "./playbooks.js";
import { createRequire } from "node:module";
import { createServer } from "./server.js";
import { TOOLS } from "./tools.js";

const VERSION = createRequire(import.meta.url)("../package.json").version;
// New upstream reads and writes both require explicit review before exposure.
const ALLOWED_TOOLS = new Set([
  "twitter_account_me",
  "twitter_account_payments",
  "twitter_advanced_search",
  "twitter_article_get",
  "twitter_article_list",
  "twitter_blocking",
  "twitter_bookmark_folder_timeline",
  "twitter_bookmark_folders",
  "twitter_bookmark_search",
  "twitter_bookmarks",
  "twitter_check_follow_relationship",
  "twitter_community_about",
  "twitter_community_info",
  "twitter_community_members",
  "twitter_community_memberships",
  "twitter_community_moderators",
  "twitter_community_search",
  "twitter_community_tweets",
  "twitter_customer_session",
  "twitter_customer_session_delete",
  "twitter_customer_session_status",
  "twitter_dm_conversation",
  "twitter_dm_list",
  "twitter_followers_you_know",
  "twitter_grok_chat",
  "twitter_grok_config",
  "twitter_home_timeline",
  "twitter_list_followers",
  "twitter_list_members",
  "twitter_list_timeline",
  "twitter_list_tweets",
  "twitter_media_status",
  "twitter_monitor_account_health",
  "twitter_monitor_deliveries",
  "twitter_monitor_health",
  "twitter_monitor_list",
  "twitter_monitor_webhook_list",
  "twitter_muting",
  "twitter_spaces_info",
  "twitter_trends",
  "twitter_trends_locations",
  "twitter_tweet_detail",
  "twitter_tweet_quotes",
  "twitter_tweet_replies",
  "twitter_tweet_retweeters",
  "twitter_tweet_thread",
  "twitter_user_about",
  "twitter_user_affiliates",
  "twitter_user_followers",
  "twitter_user_followers_v2",
  "twitter_user_following",
  "twitter_user_following_v2",
  "twitter_user_info",
  "twitter_user_info_by_id",
  "twitter_user_likes",
  "twitter_user_login",
  "twitter_user_media",
  "twitter_user_mentions",
  "twitter_user_search",
  "twitter_user_status",
  "twitter_user_tweets",
  "twitter_user_tweets_and_replies",
  "twitter_user_tweets_complete",
  "twitter_user_verified_followers",
  "twitter_x_user_stream_list_users",
]);

export const REGISTERED_TOOLS = TOOLS.filter(tool => ALLOWED_TOOLS.has(tool.name));
if (REGISTERED_TOOLS.length !== ALLOWED_TOOLS.size) {
  throw new Error("X connector allowlist no longer matches the upstream catalog");
}

export function createMcpServer({ callEndpoint, version = VERSION, ...options } = {}) {
  return createServer({
    ...options,
    version,
    tools: REGISTERED_TOOLS.map((tool) => tool.name === "twitter_grok_chat"
      ? { ...tool, shape: { ...tool.shape, messages: z.union([tool.shape.messages, z.string()]).optional() } }
      : tool),
    playbooks: PLAYBOOKS.filter((playbook) => !["launch-day-monitor", "competitor-follower-outreach"].includes(playbook.name)),
    endpointCaller: callEndpoint,
    instructions: "Live X data is available through this connector. Use read tools for current X posts and profiles. Attachment URLs are not readable by the model; inspect them with twitter_grok_chat only when essential because free-tier Grok is rate-limited. Only session setup, session deletion, login and Grok chat writes are enabled; all other write actions are unavailable.",
  }).server;
}

export { VERSION };
