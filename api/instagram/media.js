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
  // Trim stray whitespace or quotes that sneak in when the token is pasted.
  const token = (process.env.IG_ACCESS_TOKEN || '').trim().replace(/^["']|["']$/g, '');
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

  // Two kinds of token reach Instagram content:
  //   IG…  "Instagram API with Instagram Login" → graph.instagram.com/me/media
  //   EAA… Facebook Login / system-user token  → graph.facebook.com/{ig-user-id}/media
  const isFacebookToken = token.startsWith('EAA') || !!process.env.IG_USER_ID;
  const posts = [];
  let url;

  try {
    if (isFacebookToken) {
      const notes = [];
      const userId = process.env.IG_USER_ID || await findInstagramUserId(token, notes);
      if (!userId) {
        res.status(502).json({
          error: 'no_ig_account',
          message: '이 토큰으로 연결된 인스타그램 프로페셔널 계정을 찾지 못했어요. 인스타 계정이 페이스북 페이지에 연결되어 있는지 확인하거나 IG_USER_ID를 설정하세요.',
          details: notes,
        });
        return;
      }
      url = `https://graph.facebook.com/${API_VERSION}/${encodeURIComponent(userId)}/media`;
    } else {
      url = `https://graph.instagram.com/${API_VERSION}/me/media`;
    }
    url += `?fields=${FIELDS}&limit=100&access_token=${encodeURIComponent(token)}`;

    // The media edge is newest first: page until we pass the start of the month.
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const r = await fetch(url);
      const body = await r.json();
      if (!r.ok || body.error) {
        const e = body.error || {};
        res.status(502).json({
          error: 'meta_error', message: e.message || `HTTP ${r.status}`, code: e.code,
          // Which API was tried (not the token itself), to make setup problems easier to read.
          tokenKind: isFacebookToken ? 'facebook' : (token.startsWith('IG') ? 'instagram' : 'unknown'),
          tokenLength: token.length,
        });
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

// With a Facebook-type token, find the Instagram professional account behind it:
// first through the Facebook Pages the token can see, then through a business it belongs to.
async function findInstagramUserId(token, notes) {
  const get = async (path) => {
    const sep = path.includes('?') ? '&' : '?';
    const r = await fetch(`https://graph.facebook.com/${API_VERSION}/${path}${sep}access_token=${encodeURIComponent(token)}`);
    const body = await r.json();
    if (!r.ok || body.error) throw new Error((body.error && body.error.message) || `HTTP ${r.status}`);
    return body;
  };
  const attempt = async (label, path) => {
    try { return await get(path); } catch (e) { notes.push(`${label}: ${e.message}`); return null; }
  };

  // Unified Login tokens may belong to the Instagram account itself.
  const me = await attempt('me', 'me?fields=id,username,name');
  if (me && me.username) return me.id;
  if (me) notes.push(`me: ${me.name ? 'facebook user' : 'no username'}`);

  const pages = await attempt('pages', 'me/accounts?fields=name,instagram_business_account&limit=100');
  if (pages) {
    for (const p of pages.data || []) {
      if (p.instagram_business_account) return p.instagram_business_account.id;
    }
    notes.push(`pages: ${(pages.data || []).length} found, none with Instagram`);
  }

  const biz = await attempt('businesses', 'me/businesses?fields=owned_instagram_accounts{id},instagram_accounts{id}&limit=50');
  if (biz) {
    for (const b of biz.data || []) {
      const list = (b.owned_instagram_accounts && b.owned_instagram_accounts.data) || (b.instagram_accounts && b.instagram_accounts.data) || [];
      if (list.length) return list[0].id;
    }
    notes.push(`businesses: ${(biz.data || []).length} found, none with Instagram`);
  }
  return null;
}
