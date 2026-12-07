declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    TELEGRAM_BOT_ID?: string;
    OWNER_TELEGRAM_ID?: string;
    ADMIN_TELEGRAM_IDS?: string;
  }
}
