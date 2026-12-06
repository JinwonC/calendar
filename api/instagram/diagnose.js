// TEMPORARY: reports which Meta permissions the token has and what the insights
// call returns for the latest post. No post content is returned. Remove once fixed.
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const token = (process.env.IG_ACCESS_TOKEN || '').trim();
  const uid = process.env.IG_USER_ID;
  const g = async (url) => {
    const r = await fetch(`${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`);
    const b = await r.json().catch(() => ({}));
    return b.error ? { error: { code: b.error.code, sub: b.error.error_subcode, msg: b.error.message } } : b;
  };
  const out = {};
  for (const v of ['v21.0', 'v23.0']) {
    const media = await g(`https://graph.facebook.com/${v}/${uid}/media?fields=id,media_product_type&limit=1`);
    const id = media.data && media.data[0] && media.data[0].id;
    out[v] = { mediaOk: !!id };
    if (!id) { out[v].mediaError = media.error; continue; }
    for (const m of ['views', 'reach', 'plays', 'likes', 'saved', 'shares', 'total_interactions']) {
      const r = await g(`https://graph.facebook.com/${v}/${id}/insights?metric=${m}`);
      out[v][m] = r.error ? r.error : (r.data && r.data[0] ? 'ok' : 'empty');
    }
  }
  const perms = await g('https://graph.facebook.com/v23.0/me/permissions');
  out.permissions = perms.error ? perms.error : (perms.data || []).filter((p) => p.status === 'granted').map((p) => p.permission);
  const ads = await g('https://graph.facebook.com/v23.0/me/adaccounts?fields=id&limit=5');
  out.adAccounts = ads.error ? ads.error : (ads.data || []).length;
  res.status(200).json(out);
};
