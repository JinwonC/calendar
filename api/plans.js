// Upload plans, shared across devices. Stored as one JSON file in a private Vercel Blob store.
//
//   GET    /api/plans               → { plans: [...] }
//   POST   /api/plans  { plan }     → add or update one plan        → { plans }
//   POST   /api/plans  { plans }    → merge many (import / first sync) → { plans, added }
//   DELETE /api/plans?id=…          → remove one plan              → { plans }
//
// Needs BLOB_READ_WRITE_TOKEN (set when the Blob store is connected to the project).
const { get, put } = require('@vercel/blob');
const checkPasscode = require('./_lib/auth');

const PATH = 'calendar/plans.json';
const TYPES = new Set(['reels', 'carousel', 'feed', 'story', 'ad']);

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!checkPasscode(req, res)) return;
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    res.status(503).json({ error: 'not_configured', message: 'BLOB_READ_WRITE_TOKEN is not set.' });
    return;
  }

  try {
    if (req.method === 'GET') {
      res.status(200).json({ plans: await readPlans() });
      return;
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const plans = await readPlans();
      if (body.plan) {
        const plan = clean(body.plan);
        if (!plan) return bad(res, 'plan is missing a date or title.');
        const i = plans.findIndex((p) => p.id === plan.id);
        if (i >= 0) plans[i] = plan; else plans.push(plan);
        await writePlans(plans);
        res.status(200).json({ plans });
        return;
      }
      if (Array.isArray(body.plans)) {
        const ids = new Set(plans.map((p) => p.id));
        const added = body.plans.map(clean).filter((p) => p && !ids.has(p.id));
        if (added.length) await writePlans(plans.concat(added));
        res.status(200).json({ plans: plans.concat(added), added: added.length });
        return;
      }
      return bad(res, 'Send { plan } or { plans }.');
    }

    if (req.method === 'DELETE') {
      const id = String(req.query.id || '');
      const plans = (await readPlans()).filter((p) => p.id !== id);
      await writePlans(plans);
      res.status(200).json({ plans });
      return;
    }

    res.setHeader('Allow', 'GET, POST, DELETE');
    res.status(405).json({ error: 'method_not_allowed' });
  } catch (err) {
    res.status(500).json({ error: 'storage_error', message: String((err && err.message) || err) });
  }
};

async function readPlans() {
  const r = await get(PATH, { access: 'private', useCache: false }).catch((e) => {
    if (e && e.name === 'BlobNotFoundError') return null;
    throw e;
  });
  if (!r || r.statusCode !== 200 || !r.stream) return [];
  const text = await new Response(r.stream).text();
  try {
    const data = JSON.parse(text);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writePlans(plans) {
  plans.sort((a, b) => a.date.localeCompare(b.date));
  return put(PATH, JSON.stringify(plans), {
    access: 'private',
    allowOverwrite: true,
    addRandomSuffix: false,
    contentType: 'application/json',
    cacheControlMaxAge: 60,
  });
}

// Keep only the fields the calendar uses, with sane lengths.
function clean(p) {
  if (!p || typeof p !== 'object') return null;
  const date = String(p.date || '');
  const title = String(p.title || '').trim().slice(0, 100);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !title) return null;
  return {
    id: String(p.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 64),
    date,
    type: TYPES.has(p.type) ? p.type : 'reels',
    title,
    memo: String(p.memo || '').slice(0, 2000),
    done: !!p.done,
  };
}

function bad(res, message) {
  res.status(400).json({ error: 'bad_request', message });
}
