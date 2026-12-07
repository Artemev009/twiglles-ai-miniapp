import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync, sign } from 'node:crypto';
import ts from 'typescript';

// Isolated test runtime. The generated key and in-memory database never reach production.
export function createFixture() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../drizzle/0000_solid_peter_parker.sql',import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
  const DB={prepare(sql){const stmt=sqlite.prepare(sql);function bound(values=[]){return{bind(...v){return bound(v);},async run(){const result=stmt.run(...values);return{meta:{last_row_id:Number(result.lastInsertRowid),changes:Number(result.changes)}};},async first(){return stmt.get(...values)||null;},async all(){return{results:stmt.all(...values)};}};}return bound();}};
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const env={DB,TELEGRAM_BOT_ID:'123',OWNER_TELEGRAM_ID:'1',ADMIN_TELEGRAM_IDS:'3'};
  function compile(path){let source=fs.readFileSync(new URL(path,import.meta.url),'utf8');source=source.replace(/import\s+\{\s*env\s*\}\s+from\s+["']cloudflare:workers["'];/,'').replace('e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d',publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex'));const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const routes={};new Function('env','exports',compiled)(env,routes);return routes;}
  const routes=compile('../app/api/state/route.ts'),health=compile('../app/api/health/route.ts');
  function authorization(id,date=Math.floor(Date.now()/1000)){const data=new URLSearchParams({auth_date:String(date),user:JSON.stringify({id,first_name:`User ${id}`}),chat_instance:'test'});const check='123:WebAppData\n'+[...data].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join('\n');data.set('signature',sign(null,Buffer.from(check),privateKey).toString('base64url'));return `tma ${data}`;}
  return{sqlite,env,routes,health,authorization};
}
