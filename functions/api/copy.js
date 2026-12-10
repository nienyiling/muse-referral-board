// POST /api/copy — 成功複製一次，記一次數。
// Body: { "code": "QDOI5N" }
// 計次用單一原子更新：UPDATE codes SET used = used + 1 WHERE code = ? AND used < 30，
// used 絕不會超過 30；同一 IP 對同一組碼、同一天只計一次
// （先以 copy_log 主鍵 (ip, code, day) 搶下當日名額，搶不到就只回傳現況、不加次數）。
// 200 { ok:true, code, used, remaining, counted:true }   — 已計次
// 200 { ok:true, code, used, remaining, counted:false }  — 今天已計過，不重複計
// 200 { ok:false, error:"not_available" }                — 碼不存在、已在本站發放完畢或已被回報封鎖
// 400 { ok:false, error:"invalid_code" }
// 429 { ok:false, error:"rate_limited" }                 — 每 IP 每分鐘最多 20 次
// 500 { ok:false, error:"server_error" | "db_not_configured" }

const CODE_RE = /^[A-Z0-9]{6}$/;
const RATE_LIMIT = 20; // per IP per minute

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
    const allowed = await checkRateLimit(db, ip, 'copy', RATE_LIMIT);
    if (!allowed) return json({ ok: false, error: 'rate_limited' }, 429);

    const hasBlock = await supportsBlock(db);
    const B = hasBlock ? ' AND blocked = 0' : '';
    const row = await db.prepare(
      `SELECT used${hasBlock ? ', blocked' : ''} FROM codes WHERE code = ?`
    ).bind(code).first();
    if (!row || row.blocked || row.used >= 30) {
      return json({ ok: false, error: 'not_available' });
    }

    const day = new Date().toISOString().slice(0, 10); // UTC 日期
    // copy_log 只需要保留當天的紀錄；偶爾清一次前幾天的，避免資料表無限累積。
    if (Math.random() < 0.05) {
      await db.prepare('DELETE FROM copy_log WHERE day < ?').bind(day).run();
    }
    // 先搶當日名額：主鍵 (ip, code, day) 保證同一 IP 同一碼一天只計一次。
    const claim = await db.prepare(
      'INSERT OR IGNORE INTO copy_log (ip, code, day) VALUES (?, ?, ?)'
    ).bind(ip, code, day).run();
    if (!claim.meta || claim.meta.changes === 0) {
      return json({ ok: true, code, used: row.used, remaining: 30 - row.used, counted: false });
    }

    const upd = await db.prepare(
      `UPDATE codes SET used = used + 1 WHERE code = ? AND used < 30${B}`
    ).bind(code).run();
    if (!upd.meta || upd.meta.changes === 0) {
      return json({ ok: false, error: 'not_available' });
    }
    const fresh = await db.prepare('SELECT used FROM codes WHERE code = ?')
      .bind(code).first();
    const used = fresh ? fresh.used : row.used + 1;
    return json({ ok: true, code, used, remaining: 30 - used, counted: true });
  } catch (e) {
    return json({ ok: false, error: 'server_error' }, 500);
  }
}
