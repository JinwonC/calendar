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
//   CALENDAR_PASSWORD  passcode the page must send (x-calendar-key header)
//
// The token stays on the server; the browser only ever sees the post list.
//
// Each post also carries likes and comments, and when the token allows it:
//   views / reach / saves / shares   (instagram_manage_insights)
//   isAd                             (ads_read on an ad account that ran the post)
// What was available comes back in `features`, so the page can say what is missing.

const checkPasscode = require('../_lib/auth');

const API_VERSION = 'v23.0';
const FIELDS = [
  'id', 'caption', 'media_type', 'media_product_type',
  'media_url', 'thumbnail_url', 'permalink', 'timestamp',
  'like_count', 'comments_count',
].join(',');
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map(); // "2026-12" -> { at, body }  (lives as long as the function instance)
const MAX_PAGES = 15; // 15 × 100 posts is plenty for walking back a few months

module.exports = async function handler(req, res) {
  if (!checkPasscode(req, res)) return;
  // Responses are behind a passcode, so only the browser may cache them, never a shared CDN.
  res.setHeader('Cache-Control', 'private, max-age=60');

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

  const cacheKey = `${year}-${month}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS && req.query.refresh !== '1') {
    res.status(200).json(hit.body);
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
  let url, accountUrl;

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
    accountUrl = url.replace(/\/media$/, '') + `?fields=followers_count&access_token=${encodeURIComponent(token)}`;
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
          likes: m.like_count ?? null,
          comments: m.comments_count ?? null,
        });
      }
      if (reachedOlder) break;
      url = body.paging && body.paging.next;
    }
  } catch (err) {
    res.status(502).json({ error: 'network_error', message: String(err && err.message || err) });
    return;
  }

  const host = isFacebookToken ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
  const [insights, ads, followers] = await Promise.all([
    addInsights(posts, host, token),
    isFacebookToken ? markAds(posts, token) : { ok: false, reason: 'Instagram 로그인 토큰은 광고 정보를 볼 수 없어요.' },
    fetch(accountUrl).then((r) => r.json()).then((b) => b.followers_count ?? null).catch(() => null),
  ]);

  const body = { posts, followers, features: { insights, ads } };
  cache.set(cacheKey, { at: Date.now(), body });
  res.status(200).json(body);
};

// ---- Stats ---------------------------------------------------------------
// One insights call per post, a few at a time. A permissions error on the first
// post means the token lacks instagram_manage_insights: stop and say so.
async function addInsights(posts, host, token) {
  const call = async (id, metrics) => {
    const r = await fetch(`${host}/${API_VERSION}/${id}/insights?metric=${metrics}&access_token=${encodeURIComponent(token)}`);
    const body = await r.json();
    if (!r.ok || body.error) throw body.error || { message: `HTTP ${r.status}` };
    const out = {};
    for (const m of body.data || []) out[m.name] = m.values && m.values[0] ? m.values[0].value : m.total_value && m.total_value.value;
    return out;
  };
  let denied = null;
  const one = async (p) => {
    if (denied || p.productType === 'STORY') return;
    try {
      let s;
      try { s = await call(p.id, 'views,reach,saved,shares'); }
      catch (e) {
        if (isPermissionError(e)) throw e;
        s = await call(p.id, 'reach,saved'); // older post types don't support every metric
      }
      p.views = s.views ?? null;
      p.reach = s.reach ?? null;
      p.saves = s.saved ?? null;
      p.shares = s.shares ?? null;
    } catch (e) {
      if (isPermissionError(e)) denied = e.message || 'permission denied';
    }
  };
  for (let i = 0; i < posts.length && !denied; i += 8) {
    await Promise.all(posts.slice(i, i + 8).map(one));
  }
  return denied ? { ok: false, reason: denied } : { ok: true };
}

function isPermissionError(e) {
  return e && (e.code === 10 || e.code === 200 || (e.code >= 200 && e.code < 300) || /permission/i.test(e.message || ''));
}

// ---- Ads -----------------------------------------------------------------
// Find Instagram posts used in any ad (boosted posts included) in the ad accounts
// the token can see, and flag them.
async function markAds(posts, token) {
  if (!posts.length) return { ok: true, accounts: 0 };
  const g = async (path) => {
    const r = await fetch(`https://graph.facebook.com/${API_VERSION}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`);
    const body = await r.json();
    if (!r.ok || body.error) throw body.error || { message: `HTTP ${r.status}` };
    return body;
  };
  let accounts;
  try {
    accounts = (await g('me/adaccounts?fields=id&limit=50')).data || [];
  } catch (e) {
    return { ok: false, reason: e.message || 'ad accounts unavailable' };
  }
  if (!accounts.length) return { ok: false, reason: '이 토큰으로 볼 수 있는 광고 계정이 없어요.' };

  const adIds = new Set();
  const since = Math.floor(Math.min(...posts.map((p) => Date.parse(p.timestamp))) / 1000) - 86400;
  await Promise.all(accounts.map(async (a) => {
    try {
      let url = `${a.id}/ads?fields=creative{effective_instagram_media_id,source_instagram_media_id}&limit=200&filtering=${encodeURIComponent(JSON.stringify([{ field: 'updated_time', operator: 'GREATER_THAN', value: since }]))}`;
      for (let page = 0; url && page < 5; page++) {
        const body = await g(url);
        for (const ad of body.data || []) {
          const c = ad.creative || {};
          if (c.effective_instagram_media_id) adIds.add(String(c.effective_instagram_media_id));
          if (c.source_instagram_media_id) adIds.add(String(c.source_instagram_media_id));
        }
        url = null;
        if (body.paging && body.paging.next) {
          const next = new URL(body.paging.next);
          next.searchParams.delete('access_token');
          url = `${next.pathname.replace(/^\/v[\d.]+\//, '')}?${next.searchParams}`;
        }
      }
    } catch { /* one account failing shouldn't hide the rest */ }
  }));
  for (const p of posts) p.isAd = adIds.has(String(p.id));
  return { ok: true, accounts: accounts.length };
}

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
