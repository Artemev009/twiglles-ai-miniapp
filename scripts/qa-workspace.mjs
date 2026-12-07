import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixture } from './workspace-fixture.mjs';

// Loopback-only browser QA with real route handlers, a temporary key, and an isolated DB.
const fixture=createFixture(),root=path.resolve(fileURLToPath(new URL('../public/',import.meta.url)));
let unavailable=false,loseNextResponse=false;
function launch(id){return '/miniapp/#'+new URLSearchParams({tgWebAppData:fixture.authorization(id).slice(4),tgWebAppVersion:'9.6',tgWebAppPlatform:'tdesktop'});}
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.woff2':'font/woff2'};
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1:4175');
    if(url.pathname==='/__qa'){
      res.setHeader('content-type','text/html; charset=utf-8');res.end(`<h1>Isolated workspace QA</h1><p>${unavailable?'API offline':'API online'} · ${loseNextResponse?'Next write response will be lost':'Normal responses'}</p><p><a href="${launch(1)}">Owner workspace</a> · <a href="${launch(2)}">Second participant</a></p><form method="post" action="/__qa/control"><button name="mode" value="offline">Simulate server offline</button><button name="mode" value="online">Restore server</button><button name="mode" value="lost">Lose next write response</button></form>`);return;
    }
    if(url.pathname==='/__qa/control'&&req.method==='POST'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);const mode=new URLSearchParams(Buffer.concat(chunks).toString()).get('mode');if(mode==='offline')unavailable=true;if(mode==='online')unavailable=false;if(mode==='lost')loseNextResponse=true;res.writeHead(303,{location:'/__qa'});res.end();return;
    }
    if(url.pathname==='/api/state'||url.pathname==='/api/health'){
      if(unavailable){res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({error:'Test outage'}));return;}
      const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=Buffer.concat(chunks);
      const request=new Request(url,{method:req.method,headers:req.headers,body:body.length?body:undefined});
      const handler=url.pathname==='/api/health'?fixture.health.GET:fixture.routes[req.method];
      const response=await handler(request);
      if(req.method==='POST'&&loseNextResponse){loseNextResponse=false;res.destroy();return;}
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
    }
    const filename=path.resolve(root,'.'+decodeURIComponent(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
    if(!filename.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
    const content=await fs.readFile(filename);res.writeHead(200,{'content-type':types[path.extname(filename)]||'application/octet-stream','cache-control':'no-store'});res.end(content);
  }catch{res.writeHead(404);res.end('Not found');}
});
server.listen(4175,'127.0.0.1',()=>console.log('Isolated browser QA: http://127.0.0.1:4175/__qa'));
process.on('SIGINT',()=>server.close(()=>{fixture.sqlite.close();process.exit(0);}));
