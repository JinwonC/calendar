// Vercel serverless function: returns Instagram posts for one month.
//
// GET /api/instagram/media?year=2026&month=12
//
// Environment variables (set in Vercel → Project → Settings → Environment Variables):
//   IG_ACCESS_TOKEN  long-lived Instagram access token (required)
//   IG_USER_ID       Instagram business account id. Set it when the token comes from
//                    Facebook Login (graph.facebook.com). Leave it empty for a token
//                    from "Instagram API with Instagram Login" (graph.instagram.com).
//
// The token stays on the server; the browser only ever sees the post list.

const API_VERSION = 'v21.0';
const FIELDS = [
  'id', 'caption', 'media_type', 'media_product_type',
  'media_url', 'thumbnail_url', 'permalink', 'timestamp',
].join(',');
const MAX_PAGES = 15; // 15 × 100 posts is plenty for walking back a few months

module.exports = async function handler(req, res) {
  const token = process.env.IG_ACCESS_TOKEN;
  if (!token) {
    res.status(503).json({ error: 'not_configured', message: 'IG_ACCESS_TOKEN is not set.' });
    return;
  }

  const year = Number(req.query.year);
  const month = Number(req.query.month); // 1–12
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    res.status(400).json({ error: 'bad_request', message: 'year and month (1-12) are required.' });
    return;
  }

  // Pad the window by a day on each side so posts near midnight still land in the
  // right cell after the browser converts them to local time.
  const start = Date.UTC(year, month - 1, 1) - 86400000;
  const end = Date.UTC(year, month, 1) + 86400000;

  const userId = process.env.IG_USER_ID;
  const base = userId
    ? `https://graph.facebook.com/${API_VERSION}/${encodeURIComponent(userId)}/media`
    : `https://graph.instagram.com/${API_VERSION}/me/media`;

  let url = `${base}?fields=${FIELDS}&limit=100&access_token=${encodeURIComponent(token)}`;
  const posts = [];

  try {
    // The media edge is newest first: page until we pass the start of the month.
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const r = await fetch(url);
      const body = await r.json();
      if (!r.ok || body.error) {
        const e = body.error || {};
        res.status(502).json({ error: 'meta_error', message: e.message || `HTTP ${r.status}`, code: e.code });
        return;
      }
      let reachedOlder = false;
      for (const m of body.data || []) {
        const t = Date.parse(m.timestamp);
        if (t >= end) continue;
        if (t < start) { reachedOlder = true; break; }
        posts.push({
          id: m.id,
          caption: m.caption || '',
          mediaType: m.media_type,               // IMAGE | VIDEO | CAROUSEL_ALBUM
          productType: m.media_product_type,     // FEED | REELS | STORY
          thumbnail: m.thumbnail_url || m.media_url || null,
          permalink: m.permalink,
          timestamp: m.timestamp,
        });
      }
      if (reachedOlder) break;
      url = body.paging && body.paging.next;
    }
  } catch (err) {
    res.status(502).json({ error: 'network_error', message: String(err && err.message || err) });
    return;
  }

  // Cache at the edge for 5 minutes so reloading the page doesn't hit Meta's rate limits.
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  res.status(200).json({ posts });
};
