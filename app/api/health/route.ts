import { env } from 'cloudflare:workers';

export async function GET() {
  try {
    if (!env.DB || !env.TELEGRAM_BOT_ID || !env.OWNER_TELEGRAM_ID) return unavailable();
    await env.DB.prepare('SELECT id FROM members LIMIT 1').first();
    await env.DB.prepare('SELECT id FROM entries LIMIT 1').first();
    return Response.json({ status:'ok', checkedAt:new Date().toISOString() }, { headers:{ 'cache-control':'no-store' } });
  } catch { return unavailable(); }
}
function unavailable() { return Response.json({ status:'unavailable' }, { status:503, headers:{ 'cache-control':'no-store', 'retry-after':'30' } }); }
