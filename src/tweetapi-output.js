// TweetAPI v2 -> the public fields of the vendored TwitterAPIs schemas.
const aliases = {
  likeCount: "favorite_count", followerCount: "followers_count", favoritesCount: "favourites_count",
  avatar: "profile_image_url", avatarUrl: "profile_image_url", banner: "cover_picture",
  bio: "description", website: "url", isProtected: "protected", hasBirdwatchNotes: "has_community_note",
};

export function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (!value || typeof value !== "object") return value;
  const row = Object.fromEntries(Object.entries(value).map(([key, item]) => [
    Object.hasOwn(aliases, key) ? aliases[key] : key.replace(/[A-Z]/g, c => "_" + c.toLowerCase()),
    normalize(item),
  ]));
  if ((row.username || row.author) && /^\d{4}-/.test(row.created_at)) {
    const date = new Date(row.created_at);
    if (Number.isFinite(date.getTime())) {
      const [day, number, month, year, time] = date.toUTCString().split(" ");
      row.created_at = [day.slice(0, 3), month, number, time, "+0000", year].join(" ");
    }
  }
  if (row.about_profile) {
    row.account_based_in = row.about_profile.account_based_in;
    row.username_changes = row.about_profile.username_changes;
    if (Number.isFinite(Date.parse(row.username_changes?.last_changed_at))) {
      row.username_changes.last_changed_at = String(Date.parse(row.username_changes.last_changed_at));
    }
    row.location_accurate = row.about_profile.location_accurate;
    row.learn_more_url = row.about_profile.learn_more_url;
    row.created_via ??= row.about_profile.source;
  }
  if (row.author && row.id && row.text != null) {
    row.entities ??= { hashtags: row.hashtags, urls: row.urls, user_mentions: row.mentions, symbols: row.symbols };
    row.url ??= `https://x.com/${row.author.username || "i"}/status/${row.id}`;
    row.is_retweet ??= row.type === "retweet" || !!row.retweeted_tweet;
    row.is_reply ??= row.type === "reply" || !!row.reply_to;
    row.is_quote ??= row.type === "quote" || !!row.quoted_tweet;
    row.quoted_status_id ??= row.quoted_tweet?.id;
    row.in_reply_to_status_id ??= row.reply_to?.tweet_id ?? row.reply_to?.id;
    row.in_reply_to_user_id ??= row.reply_to?.user_id;
    row.in_reply_to_username ??= row.reply_to?.username;
    if (Array.isArray(row.media)) {
      for (const media of row.media) {
        media.media_url_https ??= media.thumbnail_url ?? media.url;
        media.ext_alt_text ??= media.alt_text;
      }
      row.has_video ??= row.media.some(m => ["video", "animated_gif"].includes(m.type));
    }
  }
  return row;
}

const compact = ("id url text created_at lang favorite_count retweet_count reply_count quote_count " +
  "bookmark_count view_count is_retweet is_reply is_quote conversation_id in_reply_to_status_id " +
  "in_reply_to_user_id in_reply_to_username username name followers_count verified is_blue_verified " +
  "author.id author.username author.name author.followers_count author.verified author.is_blue_verified " +
  "quoted_tweet.id quoted_tweet.url quoted_tweet.author.username retweeted_tweet.id retweeted_tweet.url " +
  "retweeted_tweet.author.username").split(" ");
const envelope = new Set(["count", "next_cursor", "cursor", "has_more", "partial", "error", "message", "reason"]);

function project(value, paths) {
  if (Array.isArray(value)) return value.map(item => project(item, paths));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) =>
    paths.some(p => p === key || p.startsWith(key + "."))).map(([key, item]) =>
    [key, paths.includes(key) ? item : project(item, children(paths, key))]));
}

function children(paths, key) {
  return paths.filter(p => p.startsWith(key + ".")).map(p => p.slice(key.length + 1));
}

export function selectFields(result, { fields, compact: small }) {
  if (!fields && !small) return result;
  const paths = (fields || "").split(",").map(p => p.trim()).filter(Boolean);
  if (small) paths.push(...compact);
  const out = {};
  for (const [key, value] of Object.entries(result)) {
    if (envelope.has(key) || paths.includes(key)) out[key] = value;
    else if (value && typeof value === "object") {
      const selected = project(value, [...paths, ...children(paths, key)]);
      out[key] = small && !Object.keys(Array.isArray(selected) ? selected[0] || {} : selected).length ? value : selected;
    } else if (small) out[key] = value;
  }
  return out;
}
