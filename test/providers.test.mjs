import assert from "node:assert/strict";
import test from "node:test";
import { createMcpServer, REGISTERED_TOOLS } from "../src/mcp-server.js";

const user = { id: "1", username: "alice", followerCount: 12, bio: "hello" };
const tweet = { id: "2", text: "post", author: user, likeCount: 5, article: { title: "title" } };
const page = data => ({ data, pagination: { nextCursor: null } });
const routes = {
  "search": ["advanced_search user_mentions user_media list_tweets", page([tweet])],
  "user/by-username": ["user_info", { data: user }],
  "user/by-id": ["user_info_by_id", { data: user }],
  "user/about-account": ["user_about", { data: user }],
  "user/friendship": ["check_follow_relationship", { data: { following: true } }],
  "user/tweets": ["user_tweets user_tweets_complete", page([tweet])],
  "user/tweets-and-replies": ["user_tweets_and_replies", page([tweet])],
  "user/affiliates": ["user_affiliates", page([user])],
  "user/followers": ["user_followers_v2", page([user])],
  "user/following": ["user_following_v2", page([user])],
  "user/followers-list": ["user_followers", page([user])],
  "user/following-list": ["user_following", page([user])],
  "user/verified-followers": ["user_verified_followers", page([user])],
  "tweet/details": ["tweet_detail tweet_replies article_get", { data: { tweet, replies: [tweet] } }],
  "tweet/retweets": ["tweet_retweeters", page([user])],
  "tweet/quotes": ["tweet_quotes", page([tweet])],
  "list/tweets": ["list_timeline", page([tweet])],
  "list/followers": ["list_followers", page([user])],
  "list/members": ["list_members", page([user])],
  "space/by-id": ["spaces_info", { data: { id: "2" } }],
  "community/details": ["community_info", { data: { id: "3" } }],
  "community/search": ["community_search", { data: [{ id: "3" }], nextCursor: "more" }],
  "community/members": ["community_members", page([{ role: "member", user }])],
  "community/tweets": ["community_tweets", page([tweet])],
  "trends": ["trends", { data: { trends: [{ name: "topic" }] } }],
  "trends/locations": ["trends_locations", { data: [] }],
  "interaction/media-status": ["media_status", { data: { mediaId: "4", state: "pending" } }],
  "interaction/inbox-initial-state": ["dm_list", { conversations: [] }],
  "interaction/conversation": ["dm_conversation", { messages: [] }],
  "interaction/blocked-accounts": ["blocking", page([user])],
  "interaction/muted-accounts": ["muting", page([user])],
  "interaction/likes": ["user_likes", page([tweet])],
  "interaction/bookmarks": ["bookmarks", page([tweet])],
};
const paths = new Map([["user_search", "search"]]);
for (const [path, [names]] of Object.entries(routes)) {
  for (const name of names.split(" ")) paths.set(name, path);
}
const input = { query: "test", id: "2", user_id: "1", username: "alice",
  source_user_id: "1", target_user_id: "2", media_id: "4", list_id: "3",
  community_id: "3", conversation_id: "1-2", max: 1 };
const parse = result => {
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
function setup(t, options = {}) {
  const calls = [];
  const server = createMcpServer({
    apiKey: "primary-secret", tweetApiKey: "other-key", tweetApiAuthToken: "other-session", tweetApiProxy: "proxy:80@user:password",
    fetchImpl: async (url, init) => {
      const u = new URL(url);
      calls.push({ u, init });
      const path = u.pathname.slice(7);
      return Response.json(u.searchParams.get("type") === "People" ? page([user]) : routes[path][1]);
    }, ...options,
  });
  t.after(() => server.close());
  return { calls, tools: server._registeredTools };
}

test("every exposed tool accepts endpoint and routes or rejects before I/O", async t => {
  const { tools, calls } = setup(t);
  assert.equal(REGISTERED_TOOLS.length, 65);
  assert.equal(paths.size, 40);
  for (const { name, shape } of REGISTERED_TOOLS) {
    const tool = tools[name];
    const key = name.slice(8);
    const args = Object.fromEntries(Object.entries(input).filter(([k]) => k in shape));
    if (args.user_id) delete args.username;
    assert.ok(tool.inputSchema.shape.endpoint.safeParse(undefined).success);
    assert.ok(tool.inputSchema.shape.endpoint.safeParse("primary").success);
    assert.ok(!tool.inputSchema.shape.endpoint.safeParse("other").success);
    calls.length = 0;
    const result = await tool.handler({ ...args, endpoint: "alternative" });
    if (!paths.has(key)) {
      assert.equal(result.isError, true, name);
      assert.match(result.content[0].text, /unsupported/);
      assert.equal(calls.length, 0);
      continue;
    }
    parse(result);
    assert.equal(calls.at(-1).u.pathname, "/tw-v2/" + paths.get(key), name);
    for (const { u, init } of calls) {
      assert.equal(u.origin, "https://api.tweetapi.com");
      assert.equal(init.headers["X-API-Key"], "other-key");
      assert.equal(init.redirect, "error");
      assert.equal(u.searchParams.get("authToken"), u.pathname.includes("/interaction/") ? "other-session" : null);
      assert.doesNotMatch(JSON.stringify([u, init]), /primary-secret|endpoint=|Authorization/);
    }
  }
});

test("default and explicit selection, no selector forwarded to primary", async t => {
  assert.throws(() => createMcpServer({ defaultEndpoint: "typo" }), /X_DEFAULT_ENDPOINT/);
  for (const defaultEndpoint of [undefined, "alternative"]) {
    const primary = [];
    const { tools, calls } = setup(t, { defaultEndpoint, callEndpoint: (path, args) => primary.push(args) });
    const run = tools.twitter_user_info.handler;
    await run({ username: "alice" });
    assert.equal(calls.length, defaultEndpoint ? 1 : 0);
    await run({ username: "alice", endpoint: "primary" });
    assert.deepEqual(primary.at(-1), { username: "alice" });
    const { user } = parse(await run({ username: "@alice", endpoint: "alternative" }));
    assert.equal(user.followers_count, 12);
    assert.equal(user.description, "hello");
    assert.equal(calls.at(-1).u.searchParams.get("username"), "alice");
  }
});

test("nested fields, Top wrappers, cursor, URL parsing, replies and complete timelines", async t => {
  const urls = [];
  const { tools } = setup(t, { defaultEndpoint: "alternative", fetchImpl: async url => {
    const u = new URL(url);
    urls.push(u);
    if (u.pathname.endsWith("/search")) return Response.json({
      data: [{ type: "tweet", content: tweet }], pagination: { nextCursor: "a+b" },
    });
    if (u.pathname.endsWith("/details")) return Response.json({ data: { replies: [tweet], nextCursor: "more" } });
    return Response.json({ data: [tweet], pagination: { nextCursor: urls.length === 3 ? "next" : null } });
  } });
  const page = parse(await tools.twitter_advanced_search.handler({ query: "a b", product: "Top", cursor: "c+d", fields: "tweets.author.username,favorite_count" }));
  assert.deepEqual(page.tweets, [{ author: { username: "alice" }, favorite_count: 5 }]);
  assert.equal(page.next_cursor, "a+b");
  assert.equal(urls[0].searchParams.get("cursor"), "c+d");
  const replies = parse(await tools.twitter_tweet_replies.handler({ url: "https://x.com/u/status/123?s=1", sort: "latest" }));
  assert.equal(replies.next_cursor, "more");
  const history = parse(await tools.twitter_user_tweets_complete.handler({ user_id: "1", max: 2 }));
  assert.equal(history.count, 2);
  assert.equal(history.has_more, false);
  assert.equal(urls[1].searchParams.get("sortBy"), "Recency");
  assert.equal(urls[1].searchParams.get("tweetId"), "123");
  assert.equal(urls[3].searchParams.get("cursor"), "next");
});

test("no credential forwarding, error reflection or fallback", async t => {
  let n = 0;
  for (const [opts, args, pattern] of [
    [{ tweetApiKey: undefined }, {}, /TWEETAPI_KEY/],
    [{ tweetApiAuthToken: undefined }, {}, /TWEETAPI_AUTH_TOKEN/],
    [{}, { auth_token: "secret", ct0: "secret" }, /Inline/],
    [{}, {}, /429/],
  ]) {
    const { tools } = setup(t, { ...opts, defaultEndpoint: "alternative", fetchImpl: async () => {
      n++;
      return new Response("secret", { status: 429 });
    } });
    const result = await tools.twitter_bookmarks.handler(args);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, pattern);
    assert.doesNotMatch(result.content[0].text, /secret/);
  }
  assert.equal(n, 1);
});

test("reject misconfiguration, invalid responses and cursor loops", async t => {
  assert.throws(() => createMcpServer({ baseUrl: "https://api.tweetapi.com/tw-v2" }), /TWITTERAPIS_BASE_URL/);
  for (const body of [{}, { error: "secret" }, { data: [{}] }, { data: [], pagination: { nextCursor: "same" } }]) {
    const { tools } = setup(t, { fetchImpl: async () => Response.json(body) });
    const result = await tools.twitter_user_tweets.handler({ user_id: "1", endpoint: "alternative", cursor: "same" });
    assert.equal(result.isError, true);
    assert.doesNotMatch(result.content[0].text, /secret/);
  }
});

test("alternate account configuration never enters a primary request", async t => {
  const requests = [];
  const { tools } = setup(t, { defaultEndpoint: "alternative", fetchImpl: async (url, init) => {
    requests.push({ url, init });
    return Response.json({ tweets: [] });
  } });
  parse(await tools.twitter_bookmarks.handler({ endpoint: "primary", auth_token: "primary-cookie", ct0: "csrf" }));
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests), /primary-cookie/);
  assert.doesNotMatch(JSON.stringify(requests), /other-session|other-key|proxy:80|endpoint=/);
});
