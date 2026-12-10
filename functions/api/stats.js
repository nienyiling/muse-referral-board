// GET /api/stats — 只回傳池子數量統計，絕對不回傳任何推薦碼。
// 200 { ok:true, available, remaining, used }
//   available: 池中還可發放的推薦碼組數（used < 30 且未被回報封鎖）
//   remaining: 全部可用推薦碼的本站剩餘發放次數總和
//   used:     全部推薦碼累計已被複製計次的次數總和
// 500 { ok:false, error:"server_error" | "db_not_configured" }

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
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
    if (request.method !== 'GET') {
      return json({ ok: false, error: 'method_not_allowed' }, 405);
    }
    const db = env.DB;
    if (!db) return json({ ok: false, error: 'db_not_configured' }, 500);

    const B = (await supportsBlock(db)) ? ' AND blocked = 0' : '';
    const avail = await db.prepare(
      `SELECT COUNT(*) AS available, COALESCE(SUM(30 - used), 0) AS remaining FROM codes WHERE used < 30${B}`
    ).first();
    const usedRow = await db.prepare(
      'SELECT COALESCE(SUM(used), 0) AS used FROM codes'
    ).first();
    return json({
      ok: true,
      available: avail ? avail.available : 0,
      remaining: avail ? avail.remaining : 0,
      used: usedRow ? usedRow.used : 0,
    });
  } catch (e) {
    return json({ ok: false, error: 'server_error' }, 500);
  }
}
