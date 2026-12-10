// POST /api/report — 回報「這組推薦碼不能用」。
// Body: { "code": "QDOI5N" }
// 同一 IP 對同一組碼只算一次；累積 3 個不同 IP 回報，這組碼就下架並封鎖
// （blocked = 1：不再被推薦、不能再被加入，資料保留不刪）。
// 200 { ok:true, code, reports, blocked }                 — 回報成功
// 200 { ok:true, code, reports, blocked, already:true }   — 你之前已回報過這組
// 200 { ok:false, error:"not_available" }                 — 碼不存在或已被封鎖
// 200 { ok:false, error:"report_unavailable" }            — 資料庫尚未升級（未執行 migration），回報功能暫停
// 400 { ok:false, error:"invalid_code" }
// 429 { ok:false, error:"rate_limited" }                  — 每 IP 每分鐘最多 5 次
// 500 { ok:false, error:"server_error" | "db_not_configured" }

const CODE_RE = /^[A-Z0-9]{6}$/;
const RATE_LIMIT = 5; // per IP per minute
const BLOCK_THRESHOLD = 3; // 幾個不同 IP 回報就封鎖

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
    const allowed = await checkRateLimit(db, ip, 'report', RATE_LIMIT);
    if (!allowed) return json({ ok: false, error: 'rate_limited' }, 429);

    if (!(await supportsBlock(db))) return json({ ok: false, error: 'report_unavailable' });

    const row = await db.prepare('SELECT blocked FROM codes WHERE code = ?')
      .bind(code).first();
    if (!row || row.blocked) return json({ ok: false, error: 'not_available' });

    const now = Math.floor(Date.now() / 1000);
    // 主鍵 (ip, code)：同一 IP 對同一組碼只算一次。
    const ins = await db.prepare(
      'INSERT OR IGNORE INTO reports (ip, code, ts) VALUES (?, ?, ?)'
    ).bind(ip, code, now).run();
    const already = !ins.meta || ins.meta.changes === 0;

    const cnt = await db.prepare('SELECT COUNT(*) AS n FROM reports WHERE code = ?')
      .bind(code).first();
    const reports = cnt ? cnt.n : 0;
    let blocked = false;
    if (reports >= BLOCK_THRESHOLD) {
      await db.prepare('UPDATE codes SET blocked = 1 WHERE code = ?').bind(code).run();
      blocked = true;
    }
    const out = { ok: true, code, reports, blocked };
    if (already) out.already = true;
    return json(out);
  } catch (e) {
    return json({ ok: false, error: 'server_error' }, 500);
  }
}
