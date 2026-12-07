import { env } from "cloudflare:workers";

type TelegramUser = { id: number; first_name?: string; last_name?: string; username?: string };
type Member = { id: string; name: string; username: string; role: string; status: string };
type Entry = { id: number; kind: string; body: string; created_by: string; created_at: string };

const telegramPublicKey = "e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d";

function fromHex(hex: string) {
  return Uint8Array.from(hex.match(/../g) ?? [], byte => parseInt(byte, 16));
}

function fromBase64Url(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

async function telegramUser(request: Request): Promise<TelegramUser | null> {
  const botId = env.TELEGRAM_BOT_ID;
  const header = request.headers.get("authorization") ?? "";
  if (!botId || !header.startsWith("tma ")) return null;
  const raw = header.slice(4);
  if (raw.length > 10000) return null;
  try {
    const data = new URLSearchParams(raw);
    const signature = data.get("signature");
    const authDate = Number(data.get("auth_date"));
    const now = Math.floor(Date.now() / 1000);
    if (!signature || !Number.isSafeInteger(authDate) || authDate > now + 60 || now - authDate > 86400) return null;
    data.delete("hash");
    data.delete("signature");
    const check = `${botId}:WebAppData\n` + [...data.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("\n");
    const key = await crypto.subtle.importKey("raw", fromHex(telegramPublicKey), { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("Ed25519", key, fromBase64Url(signature), new TextEncoder().encode(check));
    if (!valid) return null;
    const user = JSON.parse(data.get("user") ?? "null") as TelegramUser | null;
    return user && Number.isSafeInteger(user.id) && user.id > 0 ? user : null;
  } catch { return null; }
}

function nameOf(user: TelegramUser) {
  return [user.first_name, user.last_name].filter(Boolean).join(" ").slice(0, 100) || "Участник";
}

function administratorIds() { return (env.ADMIN_TELEGRAM_IDS ?? '').split(/[\s,]+/).filter(id => /^\d{1,20}$/.test(id)).slice(0,20); }
function configuredAdministrator(id: string) { return id === env.OWNER_TELEGRAM_ID || administratorIds().includes(id); }
function isAdministrator(member: Member) { return member.role === 'owner' || member.role === 'admin'; }

async function memberFor(db: D1Database, user: TelegramUser): Promise<Member> {
  const id = String(user.id);
  const owner = id === env.OWNER_TELEGRAM_ID;
  // Apply the open-join policy to existing requests and promote configured admins
  // before returning the team, even when those admins have not reopened the app yet.
  await db.prepare("UPDATE members SET status='approved' WHERE status='pending'").run();
  const admins = administratorIds().filter(adminId => adminId !== env.OWNER_TELEGRAM_ID);
  if (admins.length) await db.prepare(`UPDATE members SET role='admin', status='approved' WHERE id IN (${admins.map(() => '?').join(',')}) AND (role!='admin' OR status!='approved')`).bind(...admins).run();
  if (configuredAdministrator(id)) {
    const role = owner ? 'owner' : 'admin';
    const displayName = owner ? 'Иван Артемьев' : nameOf(user);
    await db.prepare("INSERT INTO members (id, name, username, role, status) VALUES (?, ?, ?, ?, 'approved') ON CONFLICT(id) DO UPDATE SET name=excluded.name, username=excluded.username, role=excluded.role, status='approved' WHERE members.name!=excluded.name OR members.username!=excluded.username OR members.role!=excluded.role OR members.status!='approved'")
      .bind(id, displayName, user.username ?? "", role).run();
  } else {
    await db.prepare("INSERT INTO members (id, name, username, role, status) VALUES (?, ?, ?, 'editor', 'approved') ON CONFLICT(id) DO UPDATE SET name=excluded.name, username=excluded.username, role='editor' WHERE members.name!=excluded.name OR members.username!=excluded.username OR members.role!='editor'")
      .bind(id, nameOf(user), user.username ?? "").run();
  }
  return (await db.prepare("SELECT id, name, username, role, status FROM members WHERE id=?").bind(id).first<Member>())!;
}

function unauthorized(status = 401, error = "Telegram authorization required") {
  return Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });
}

async function context(request: Request) {
  if (!env.DB) return { error: unauthorized(503, "Database is not configured") };
  if (!env.TELEGRAM_BOT_ID || !env.OWNER_TELEGRAM_ID) return { error: unauthorized(503, "Telegram app is being configured") };
  const user = await telegramUser(request);
  if (!user) return { error: unauthorized() };
  const member = await memberFor(env.DB, user);
  if (member.status !== 'approved') return { error: Response.json({ access: 'blocked', error: 'Доступ закрыт администратором' }, { status: 403, headers: { 'cache-control': 'no-store' } }) };
  return { db: env.DB, user, member };
}

export async function GET(request: Request) {
  try {
    const auth = await context(request);
    if (auth.error) return auth.error;
    const { db, member } = auth;
    const entries = (await db.prepare("SELECT id, kind, body, created_by, created_at FROM entries WHERE CASE WHEN json_valid(body) THEN COALESCE(json_extract(body, '$.deleted'), 0)=0 ELSE 0 END ORDER BY id DESC").all<Entry>()).results;
    const members = (await db.prepare("SELECT id, name, username, role, status FROM members ORDER BY created_at ASC").all<Member>()).results;
    return Response.json({ access: "approved", member, members: isAdministrator(member) ? members : members.filter(item => item.status === 'approved'), entries: entries.map(entry => ({ ...entry, body: JSON.parse(entry.body) })).filter(entry => isRecord(entry.body)) }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return unauthorized(500, "Could not load workspace");
  }
}

export async function POST(request: Request) {
  try {
    const auth = await context(request);
    if (auth.error) return auth.error;
    const { db, member } = auth;
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > 32768) return unauthorized(413, 'Слишком большой объём текста');
    let input: Record<string, unknown>;
    try { const parsed = JSON.parse(raw); if (!isRecord(parsed)) return unauthorized(400, 'Некорректный запрос'); input = parsed; }
    catch { return unauthorized(400, 'Некорректный запрос'); }
    const requestId = typeof input.requestId === 'string' && /^[a-zA-Z0-9-]{16,80}$/.test(input.requestId) ? input.requestId : null;
    if (input.action === "approve") {
      if (!isAdministrator(member) || typeof input.id !== 'string') return unauthorized(403, 'Нужны права администратора');
      await db.prepare("UPDATE members SET status='approved' WHERE id=?").bind(input.id).run();
      return Response.json({ ok: true });
    }
    if (input.action === 'revoke') {
      if (!isAdministrator(member) || typeof input.id !== 'string' || configuredAdministrator(input.id)) return unauthorized(403, 'Нужны права администратора');
      await db.prepare("UPDATE members SET status='blocked' WHERE id=? AND role NOT IN ('owner','admin')").bind(input.id).run();
      return Response.json({ ok: true });
    }
    if (['updateReference', 'deleteReference', 'updateContent'].includes(String(input.action))) {
      if (!Number.isSafeInteger(input.entryId)) return unauthorized(400, 'Не выбран материал');
      const kind = input.action === 'updateContent' ? 'content' : 'reference';
      const existing = await db.prepare('SELECT id, kind, body, created_by, created_at FROM entries WHERE id=? AND kind=?').bind(input.entryId, kind).first<Entry>();
      if (!existing) return unauthorized(404, 'Материал больше недоступен');
      const previous = JSON.parse(existing.body) as Record<string, unknown>;
      if (requestId && previous._lastMutation === requestId) return entryResponse(existing);
      if (previous.deleted) return unauthorized(404, 'Материал уже убран из рабочего пространства');
      if (input.action === 'deleteReference' && !isAdministrator(member) && existing.created_by !== member.id) return unauthorized(403, 'Убрать референс может автор или администратор');
      if (input.expectedRevision !== (Number(previous.revision) || 0)) return unauthorized(409, 'Материал изменился. Откройте актуальную версию перед сохранением.');
      const patch = input.action === 'deleteReference' ? { deleted: true } : selectFields(isRecord(input.body) ? input.body : {}, kind);
      const next = { ...previous, ...patch, revision: (Number(previous.revision) || 0) + 1, updatedBy: member.name, updatedAt: new Date().toISOString(), _lastMutation: requestId };
      if (!(kind === 'content' ? validContent(next) : validReference(next))) return unauthorized(400, 'Проверьте заполненные поля');
      const serialized = JSON.stringify(next);
      const result = await db.prepare('UPDATE entries SET body=? WHERE id=? AND kind=? AND body=?').bind(serialized, input.entryId, kind, existing.body).run();
      if (result.meta.changes !== 1) return unauthorized(409, 'Другой участник изменил материал. Загрузите актуальную версию.');
      return entryResponse({ ...existing, body: serialized });
    }
    const actions: Record<string, string> = { addIdea:'idea', addReference:'reference', addComment:'comment', addContent:'content' };
    const kind = Object.hasOwn(actions, String(input.action)) ? actions[String(input.action)] : null;
    if (!kind || !isRecord(input.body)) return unauthorized(400, 'Некорректное действие');
    // A single atomic INSERT prevents duplicate creates when the connection drops after a commit.
    if (requestId) {
      const duplicate = await db.prepare("SELECT id, kind, body, created_by, created_at FROM entries WHERE kind=? AND created_by=? AND json_valid(body) AND json_extract(body, '$._requestId')=?").bind(kind, member.id, requestId).first<Entry>();
      if (duplicate) return entryResponse(duplicate);
    }
    const body = selectFields(input.body, kind);
    delete body.deleted;
    if (kind === 'idea' && (typeof body.title !== 'string' || body.title.trim().length < 2 || body.title.length > 100 || (body.source && !validUrl(body.source)))) return unauthorized(400, 'Проверьте название и ссылку идеи');
    if (kind === 'reference' && !validReference(body)) return unauthorized(400, 'Проверьте ссылку и описание');
    if (kind === 'comment' && (typeof body.text !== 'string' || body.text.trim().length < 1 || body.text.length > 500)) return unauthorized(400, 'Комментарий должен содержать от 1 до 500 символов');
    if (kind === 'comment') {
      if (!Number.isSafeInteger(body.contentId)) return unauthorized(400, 'Выберите публикацию');
      const parent = await db.prepare("SELECT body FROM entries WHERE id=? AND kind='content'").bind(body.contentId).first<{body: string}>();
      if (!parent || JSON.parse(parent.body).deleted) return unauthorized(404, 'Публикация больше недоступна');
    }
    if (kind === 'content' && !validContent(body)) return unauthorized(400, 'Проверьте поля публикации');
    if (kind === "reference") body.addedBy = member.name;
    if (kind === "idea") body.owner = member.name;
    if (kind === "comment") body.name = member.name;
    body.updatedBy = member.name; body.updatedAt = new Date().toISOString(); body.revision = 1; body._requestId = requestId;
    const result = await db.prepare("INSERT INTO entries (kind, body, created_by) SELECT ?, ?, ? WHERE ? IS NULL OR NOT EXISTS (SELECT 1 FROM entries WHERE kind=? AND created_by=? AND json_valid(body) AND json_extract(body, '$._requestId')=?)").bind(kind, JSON.stringify(body), member.id, requestId, kind, member.id, requestId).run();
    const saved = result.meta.changes === 1
      ? await db.prepare('SELECT id, kind, body, created_by, created_at FROM entries WHERE id=?').bind(result.meta.last_row_id).first<Entry>()
      : await db.prepare("SELECT id, kind, body, created_by, created_at FROM entries WHERE kind=? AND created_by=? AND json_valid(body) AND json_extract(body, '$._requestId')=?").bind(kind, member.id, requestId).first<Entry>();
    if (!saved) return unauthorized(503, 'Сохранение не подтверждено. Повторите попытку.');
    return entryResponse(saved);
  } catch {
    return unauthorized(500, 'Сервер временно недоступен. Повторите сохранение.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function entryResponse(entry: Entry) { return Response.json({ ok:true, id:entry.id, entry:{ ...entry, body:JSON.parse(entry.body) } }, { headers:{ 'cache-control':'no-store' } }); }
function selectFields(body: Record<string, unknown>, kind: string): Record<string, unknown> {
  const allowed: Record<string, string[]> = {
    content:['title','description','type','format','status','date','assignee','copy','source','referenceIds','checks','sourceIdeaId','deleted'],
    reference:['title','url','description','category','type'], idea:['title','detail','type','source','status'], comment:['text','contentId'],
  };
  return Object.fromEntries((allowed[kind] || []).filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]));
}
function validUrl(value: unknown) { try { const url = new URL(String(value)); return typeof value === 'string' && value.length <= 2000 && ['http:','https:'].includes(url.protocol); } catch { return false; } }

function validReference(body: Record<string, unknown>) {
  try {
    const url = new URL(String(body.url));
    return validUrl(body.url) && ['http:', 'https:'].includes(url.protocol)
      && typeof body.title === 'string' && body.title.length <= 100
      && (body.description === undefined || (typeof body.description === 'string' && body.description.length <= 500))
      && (body.category === undefined || (typeof body.category === 'string' && body.category.length <= 40));
  } catch { return false; }
}

function validContent(body: Record<string, unknown>) {
  return typeof body.title === "string" && body.title.trim().length >= 2 && body.title.length <= 120
    && typeof body.type === "string" && body.type.length <= 30
    && typeof body.format === "string" && body.format.length <= 40
    && typeof body.status === "string" && ["Идея", "Запланировано", "В работе", "Фактчекинг", "Дизайн / монтаж", "Согласование", "Готово", "Готово к публикации", "Опубликовано"].includes(body.status)
    && typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
    && typeof body.assignee === "string" && body.assignee.length <= 100
    && typeof body.copy === "string" && body.copy.length <= 8000
    && (body.description === undefined || (typeof body.description === 'string' && body.description.length <= 1000))
    && (body.referenceIds === undefined || (Array.isArray(body.referenceIds) && body.referenceIds.length <= 100 && body.referenceIds.every(id => Number.isSafeInteger(id) && id > 0)))
    && (body.checks === undefined || (body.checks !== null && typeof body.checks === 'object' && !Array.isArray(body.checks) && Object.values(body.checks).every(value => typeof value === 'boolean')))
    && validDate(body.date)
    && (body.deleted === undefined || typeof body.deleted === 'boolean')
    && (body.source === undefined || body.source === '' || validUrl(body.source));
}

function validDate(value: string) { const date = new Date(`${value}T12:00:00Z`); return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value; }
