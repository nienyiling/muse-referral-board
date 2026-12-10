// POST /api/add — 把一組推薦碼加入公開池。
// Body: { "code": "QDOI5N" }
// 200 { ok:true, code, used:0, remaining:30 }   — 已加入
// 200 { ok:true, duplicate:true, code }         — 已經在池子裡，不重複加入
// 400 { ok:false, error:"blocked" }             — 這組碼已被多人回報無法使用，封鎖中
// 400 { ok:false, error:"invalid_code" }        — 格式不符（必須是 6 碼英數字大寫）
// 400 { ok:false, error:"pool_full" }           — 池子已滿（200 組）
// 429 { ok:false, error:"rate_limited" }        — 每 IP 每分鐘最多 5 次
// 500 { ok:false, error:"server_error" | "db_not_configured" }

const CODE_RE = /^[A-Z0-9]{6}$/;
const MAX_CODES = 200;
const RATE_LIMIT = 5; // per IP per minute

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

    let body = null;
    try { body = await request.json(); }
    catch (e) { return json({ ok: false, error: 'invalid_json' }, 400); }
    const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!CODE_RE.test(code)) return json({ ok: false, error: 'invalid_code' }, 400);

    const ip = getClientIp(request);
    const allowed = await checkRateLimit(db, ip, 'add', RATE_LIMIT);
    if (!allowed) return json({ ok: false, error: 'rate_limited' }, 429);

    const hasBlock = await supportsBlock(db);
    const B = hasBlock ? ' AND blocked = 0' : '';
    const existing = await db.prepare(
      `SELECT code${hasBlock ? ', blocked' : ''} FROM codes WHERE code = ?`
    ).bind(code).first();
    if (existing && existing.blocked) return json({ ok: false, error: 'blocked' }, 400);
    if (existing) return json({ ok: true, duplicate: true, code });

    const countRow = await db.prepare(
      `SELECT COUNT(*) AS n FROM codes WHERE used < 30${B}`
    ).first();
    if (countRow && countRow.n >= MAX_CODES) {
      return json({ ok: false, error: 'pool_full' }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    // INSERT OR IGNORE + changes 檢查：兩人同時送同一組碼也只會寫入一次。
    const res = await db.prepare(
      'INSERT OR IGNORE INTO codes (code, used, created_at) VALUES (?, 0, ?)'
    ).bind(code, now).run();
    if (res.meta && res.meta.changes === 0) {
      const again = hasBlock
        ? await db.prepare('SELECT blocked FROM codes WHERE code = ?').bind(code).first()
        : null;
      if (again && again.blocked) return json({ ok: false, error: 'blocked' }, 400);
      return json({ ok: true, duplicate: true, code });
    }
    return json({ ok: true, code, used: 0, remaining: 30 });
  } catch (e) {
    return json({ ok: false, error: 'server_error' }, 500);
  }
}
