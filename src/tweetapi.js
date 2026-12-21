import { normalize, selectFields } from "./tweetapi-output.js";

// Only these routes can receive the separately configured TweetAPI X token.
const privateRoutes = {
  bookmarks: "bookmarks", user_likes: "likes", blocking: "blocked-accounts",
  muting: "muted-accounts", dm_list: "inbox-initial-state", dm_conversation: "conversation",
  media_status: "media-status",
};
const timelines = {
  user_tweets: "tweets", user_tweets_complete: "tweets", user_tweets_and_replies: "tweets-and-replies",
  user_affiliates: "affiliates", user_followers: "followers-list", user_following: "following-list",
  user_followers_v2: "followers", user_following_v2: "following", user_verified_followers: "verified-followers",
};
const supported = new Set([
  ...Object.keys(privateRoutes), ...Object.keys(timelines),
  "advanced_search", "user_search", "user_info", "user_info_by_id", "user_about",
  "check_follow_relationship", "user_mentions", "user_media",
  "tweet_detail", "tweet_replies", "tweet_retweeters", "tweet_quotes",
  "list_members", "list_followers", "list_timeline", "list_tweets", "spaces_info", "community_search",
  "community_info", "community_members", "community_tweets", "trends", "trends_locations", "article_get",
]);
export const supportsAlternative = name => supported.has(name.replace(/^twitter_/, ""));

class ProviderError extends Error {}
function check(condition, message = "Unexpected response from TweetAPI") {
  if (!condition) throw new ProviderError(message);
}
function handle(value) {
  const name = value?.trim().replace(/^@/, "");
  check(/^[a-zA-Z0-9_]+$/.test(name || ""), "A valid username is required");
  return name;
}
function numeric(value) {
  check(typeof value === "string" && /^\d+$/.test(value), "Expected a numeric ID string");
  return value;
}
function postId({ id, url }) {
  check(!!id !== !!url, "Provide exactly one of id or url");
  return numeric(id || url.match(/^https?:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/(?:i\/web|[\w]+)\/status(?:es)?\/(\d+)(?:[/?#]|$)/i)?.[1]);
}
function object(value) {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}
function rows(value) {
  check(Array.isArray(value));
  return value.map(object);
}

const hints = {
  400: "invalid request", 401: "check TWEETAPI_KEY", 402: "insufficient units",
  403: "access denied", 404: "resource not found", 409: "conflict",
  422: "invalid parameters", 429: "rate limited",
};

export function createTweetApi({ tweetApiKey, tweetApiAuthToken, tweetApiProxy, fetchImpl = fetch, timeoutMs }) {
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000;
  return async (tool, args, signal) => {
    const name = tool.replace(/^twitter_/, "");
    const deadline = AbortSignal.timeout(timeout);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    async function get(path, params = {}) {
      const url = new URL("https://api.tweetapi.com/tw-v2/" + path);
      for (const [key, value] of Object.entries(params)) {
        if (value != null && value !== "") url.searchParams.set(key, value);
      }
      combined.throwIfAborted();
      const response = await fetchImpl(url.href, {
        method: "GET", redirect: "error", signal: combined,
        headers: { "X-API-Key": tweetApiKey, accept: "application/json" },
      });
      // Never reflect provider bodies, request URLs or thrown fetch messages containing credentials.
      check(response.ok, `HTTP ${response.status} (${hints[response.status] || "upstream failure"})`);
      const body = object(await response.json());
      check(!body.error && body.success !== false && !(body.statusCode >= 400), "Upstream reported an error");
      return body;
    }
    try {
      check(supported.has(name), `${tool} is unsupported on alternative. Select endpoint="primary" explicitly.`);
      check(!["auth_token", "ct0", "proxy_url", "user_agent"].some(k => args[k] != null),
        "Inline X credentials are unsupported on alternative");
      check(tweetApiKey, "Missing TWEETAPI_KEY");
      const result = await adapt(name, args, get, tweetApiAuthToken, tweetApiProxy);
      return { content: [{ type: "text", text: JSON.stringify(selectFields(result, args)) }] };
    } catch (error) {
      const detail = deadline.aborted ? `timed out after ${timeout}ms` : signal?.aborted ? "cancelled"
        : error instanceof ProviderError ? error.message : "request failed or invalid JSON";
      return { isError: true, content: [{ type: "text", text: "TweetAPI: " + detail }] };
    }
  };
}

async function adapt(name, a, get, token, proxy) {
  const data = async (path, params) => {
    const value = object((await get(path, params)).data);
    check(Object.keys(value).length && !value.error);
    return value;
  };
  const profile = username => data("user/by-username", { username: handle(username) });
  const byId = userId => data("user/by-id", { userId: numeric(userId) });
  async function userId(id, username) {
    check(!!id !== !!username, "Provide one user ID or username per account");
    return numeric(id || (await profile(username)).id);
  }
  async function username(id, value) {
    check(!!id !== !!value, "Provide one user ID or username per account");
    return handle(value || (await byId(id)).username);
  }
  const about = async (id, value) => normalize(await data("user/about-account", { username: await username(id, value) }));
  const friendship = async (subjectId, targetId) => normalize(await data("user/friendship", { subjectId, targetId }));

  if (name === "user_info" || name === "user_info_by_id") {
    const user = name === "user_info" ? await profile(a.username) : await byId(a.user_id);
    check(user.id && user.username);
    return { user: normalize(user) };
  }
  if (name === "user_about") return { about: await about(a.user_id, a.username) };
  if (name === "check_follow_relationship") return { relationship: await friendship(
    await userId(a.source_user_id, a.source_username), await userId(a.target_user_id, a.target_username)) };
  let path, params = {}, key = "tweets", metadata = {};
  const product = a.product || "Latest";
  if (Object.hasOwn(timelines, name)) {
    check(!a.team, "Affiliate team filtering is unsupported");
    path = "user/" + timelines[name];
    params.userId = await userId(a.user_id, a.username);
    if (!name.startsWith("user_tweets")) key = "users";
    if (path.endsWith("-list")) params.count = a.count;
  } else if (Object.hasOwn(privateRoutes, name)) {
    check(token, "This account read requires TWEETAPI_AUTH_TOKEN");
    path = "interaction/" + privateRoutes[name];
    params.authToken = token;
    if (name === "user_likes") params.userId = numeric(a.user_id);
    if (name === "blocking" || name === "muting") key = "users";
    if (name === "media_status") {
      check(proxy, "Media status requires TWEETAPI_PROXY");
      return normalize(await data(path, { ...params, proxy, mediaId: numeric(a.media_id) }));
    }
    if (name === "dm_list") {
      const inbox = await get(path, params);
      const conversations = rows(inbox.conversations).map(c => ({ ...normalize(c), conversation_id: c.id }));
      return { conversations, count: conversations.length, inbox_timelines: normalize(inbox.inboxTimelines) };
    }
    if (name === "dm_conversation") {
      const page = await get(path, { ...params, conversationId: a.conversation_id, cursor: a.max_id });
      const messages = rows(page.messages).map(m => ({ ...normalize(m), time: Number.isFinite(Date.parse(m.createdAt)) ? String(Date.parse(m.createdAt)) : null }));
      const ids = messages.map(m => numeric(m.id)).sort((x,y) => x.length - y.length || x.localeCompare(y));
      return { conversation_id: a.conversation_id, messages, count: messages.length,
        min_entry_id: page.cursor || ids[0], max_entry_id: ids.at(-1), has_more: page.hasMore };
    }
  } else switch (name) {
    case "user_search":
    case "advanced_search":
    case "user_mentions":
    case "user_media":
    case "list_tweets": {
      path = "search";
      params.type = name === "user_search" ? "People" : product;
      params.query = a.query;
      if (name === "user_mentions") params.query = "to:" + handle(a.username);
      if (name === "user_media") params.query = "from:" + await username(a.user_id, a.username) + " filter:media";
      if (name === "list_tweets") {
        check([undefined, "true", "false"].includes(a.include_replies), "Invalid include_replies");
        params.query = "list:" + numeric(a.list_id) + " -filter:retweets";
        for (const k of ["since", "until"]) if (a[k]) params.query += " " + k + ":" + a[k];
        if (a.include_replies === "false") params.query += " -filter:replies";
      }
      if (name === "advanced_search") metadata = { query: a.query, product };
      if (params.type === "Media") {
        params.type = "Latest";
        params.query += " filter:media";
      }
      if (params.type === "People") {
        check(!a.paid_promotion, "Paid promotion filtering requires tweet results");
        key = "users";
      }
      break;
    }
    case "tweet_detail":
    case "article_get": {
      check(!a.article_id, "Owner-only article_id lookup is unsupported");
      const id = postId(a);
      const tweet = object((await data("tweet/details", { tweetId: id })).tweet);
      check(tweet.id === id, "Tweet not found or mismatched ID");
      if (name === "tweet_detail") return { id, tweet: normalize(tweet) };
      check(tweet.article?.id || tweet.article?.title, "No published article on this tweet");
      return { id, article: normalize({ ...tweet.article, author: tweet.author, publicUrl: tweet.url }) };
    }
    case "tweet_replies":
      path = "tweet/details";
      metadata.sort = a.sort || "relevance";
      params = { tweetId: postId(a), sortBy: { latest: "Recency", likes: "Likes", relevance: "Relevance" }[metadata.sort] };
      break;
    case "tweet_retweeters":
      path = "tweet/retweets";
      params.tweetId = postId(a);
      key = "users";
      break;
    case "tweet_quotes":

      check([undefined, "true", "false"].includes(a.strict), "Invalid strict option");
      if (product === "Top") {
        path = "search";
        params = { query: "quoted_tweet_id:" + postId(a), type: "Top" };
      } else {
        path = "tweet/quotes";
        params.tweetId = postId(a);
      }
      metadata.product_used = product;
      break;
    case "list_members":
    case "list_followers":
    case "list_timeline":
      path = "list/" + (name === "list_timeline" ? "tweets" : name.slice(5));
      params.listId = numeric(a.list_id);
      if (name !== "list_timeline") key = "users";
      break;
    case "community_search":
      path = "community/search";
      params.query = a.query;
      key = "communities";
      break;
    case "community_info": return { community: normalize(await data("community/details", { communityId: numeric(a.community_id) })) };
    case "community_members":
    case "community_tweets":
      path = "community/" + name.slice(10);
      params.communityId = numeric(a.community_id);
      if (name === "community_members") key = "members";
      else params.sortBy = a.ranking_mode || "Recency";
      break;
    case "spaces_info": {
      const space = normalize(await data("space/by-id", { spaceId: a.id }));
      if (a.with_listeners === "false" && space.participants) delete space.participants.listeners;
      if (a.with_replays === "false") {
        delete space.is_available_for_replay;
        delete space.total_replay_watched;
      }
      return { space };
    }
    case "trends_locations": {
      const locations = normalize(rows((await get("trends/locations")).data));
      return { locations, count: locations.length };
    }
    case "trends": {
      check(!a.category, "Explore category tabs are unsupported");
      const location = a.woeid ? { woeid: numeric(a.woeid) } : { country: a.country };
      if (location.country && !/^[a-z]{2}$/i.test(location.country)) {
        const match = rows((await get("trends/locations")).data).find(l =>
          l.name?.toLowerCase() === a.country.toLowerCase() && l.placeType?.name === "Country");
        check(match?.woeid, "Unknown country. Use an ISO country code or WOEID.");
        delete location.country;
        location.woeid = match.woeid;
      }
      const page = normalize(await data("trends", location));
      const age = Date.parse(page.as_of) - Date.parse(page.created_at);
      if (Number.isFinite(age)) page.list_age_seconds = Math.floor(age / 1000);
      page.trends = rows(page.trends).slice(0, a.count);
      return { ...page, count: page.trends.length };
    }
    default: throw new ProviderError("Unsupported operation");
  }

  // Page sizes are advisory. Truncating a page would lose rows when resuming.
  const target = name === "user_tweets_complete" ? a.max ?? 200 : 0;
  const seen = new Set();
  let cursor = a.cursor;
  const items = [];
  do {
    seen.add(cursor);
    const page = await get(path, { ...params, cursor });
    const replies = path === "tweet/details";
    const list = rows(replies ? page.data?.replies : page.data);
    cursor = replies ? page.data.nextCursor : page.pagination?.nextCursor ?? page.nextCursor;
    check(cursor == null || typeof cursor === "string");
    if (cursor && seen.has(cursor)) throw new ProviderError("Repeated pagination cursor");
    for (const raw of list) {
      const row = normalize(params.type === "Top" && raw.content ? object(raw.content) : raw);
      if (params.type === "Top" && row.text == null && row.username) continue;
      if (key === "members") check(row.user?.id);
      else check(row.id);
      if (key === "tweets") check(row.text != null);
      if (key === "members" && row.role) row.role = row.role[0].toUpperCase() + row.role.slice(1);
      if (a.paid_promotion) {
        check(typeof row.is_paid_promotion === "boolean", "Paid partnership labels unavailable for these results");
        if (row.is_paid_promotion !== (a.paid_promotion === "only")) continue;
      }
      if (name === "community_tweets" && row.is_pinned) metadata.pinned = row;
      else items.push(row);
    }
  } while (cursor && items.length < target && seen.size < 100);
  if (name === "tweet_quotes") {
    const matched = items.filter(t => t.quoted_status_id === postId(a));
    metadata.quote_matched = matched.length;
    if (a.strict === "true") items.splice(0, items.length, ...matched);
  }
  const pagination = { next_cursor: cursor || null, has_more: !!cursor };
  return { ...metadata, [key]: items, count: items.length, ...pagination };
}
