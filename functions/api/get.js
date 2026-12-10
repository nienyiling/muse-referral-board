// POST /api/get — 從公開池推薦一組推薦碼：used < 30 且未封鎖的碼中 used 最少者，
// 同次數時隨機抽一組。Body 可省略；換一組時可帶 { "exclude": "ABCDEF" }
// 盡量避開該組碼（若只剩該組，仍回傳它）。
// 200 { ok:true, code, used, remaining }
// 200 { ok:false, error:"empty" }           — 池子裡沒有可用的碼
// 429 { ok:false, error:"rate_limited" }    — 每 IP 每分鐘最多 30 次
// 500 { ok:false, error:"server_error" | "db_not_configured" }

const RATE_LIMIT = 30; // per IP per minute

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function getClientIp(request) {
  const cf = request.headers.get('CF-Connecting-IP');
  if (cf) return cf.trim();
  const xff = request.headers.get('X-Forwarded-For');
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

async function checkRateLimit(db, ip, endpoint, limit) {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - 60;
  // 清掉所有 IP 的過期紀錄（不只本 IP），避免只來一次的 IP 留下的紀錄無限累積。
  await db.prepare('DELETE FROM rate_log WHERE ts < ?')
    .bind(windowStart).run();
  const row = await db.prepare(
    'SELECT COUNT(*) AS n FROM rate_log WHERE ip = ? AND endpoint = ? AND ts >= ?'
  ).bind(ip, endpoint, windowStart).first();
  if (row && row.n >= limit) return false;
  await db.prepare('INSERT INTO rate_log (ip, endpoint, ts) VALUES (?, ?, ?)')
    .bind(ip, endpoint, now).run();
  return true;
}

// 偵測資料庫是否已執行 migrations/001_report_block.sql（有 codes.blocked 欄位與 reports 表）。
// 還沒升級時照舊版方式運作（不排除封鎖碼、回報功能暫停），避免整站連不上。
// 確認已升級後記在記憶體裡，之後不再重查；未升級則每次重查，升級後立即生效。
let blockReady = false;
async function supportsBlock(db) {
  if (blockReady) return true;
  try {
    await db.prepare(
      'SELECT (SELECT blocked FROM codes LIMIT 1) AS b, (SELECT COUNT(*) FROM reports WHERE 0) AS r'
    ).first();
    blockReady = true;
  } catch (e) {
    blockReady = false;
  }
  return blockReady;
}

export async function onRequest(context) {
  try {
    const { request, env } = context;
    if (request.method !== 'POST') {
      return json({ ok: false, error: 'method_not_allowed' }, 405);
    }
    const db = env.DB;
    if (!db) return json({ ok: false, error: 'db_not_configured' }, 500);

    let body = {};
    try { body = await request.json(); } catch (e) { body = {}; }
    const exclude = typeof body?.exclude === 'string'
      ? body.exclude.trim().toUpperCase() : '';

    const ip = getClientIp(request);
    const allowed = await checkRateLimit(db, ip, 'get', RATE_LIMIT);
    if (!allowed) return json({ ok: false, error: 'rate_limited' }, 429);

    const B = (await supportsBlock(db)) ? ' AND blocked = 0' : '';
    const { results } = await db.prepare(
      `SELECT code, used FROM codes WHERE used < 30${B} AND used = (SELECT MIN(used) FROM codes WHERE used < 30${B})`
    ).all();
    if (!results || results.length === 0) {
      return json({ ok: false, error: 'empty' });
    }

    let ties = results;
    if (exclude && results.length > 1) {
      const others = results.filter((r) => r.code !== exclude);
      if (others.length > 0) ties = others;
    }
    const pick = ties[Math.floor(Math.random() * ties.length)];
    return json({ ok: true, code: pick.code, used: pick.used, remaining: 30 - pick.used });
  } catch (e) {
    return json({ ok: false, error: 'server_error' }, 500);
  }
}
