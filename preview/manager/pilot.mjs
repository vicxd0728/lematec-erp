import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.ERP_MANAGER_PILOT_PORT || 8831);
const db = new DatabaseSync(process.env.ERP_MANAGER_PILOT_DB || join(tmpdir(), 'lematec-manager-pilot-v1.sqlite'));
db.exec('PRAGMA busy_timeout=2500; PRAGMA journal_mode=WAL');
import {createManagerPilot} from '../../erp-manager-pilot.mjs';

const storage = {
  sql: { exec(query, ...values) {
    const statement = db.prepare(query);
    return /^\s*SELECT\b/i.test(query) ? statement.all(...values) : statement.run(...values);
  }},
  transactionSync(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  },
};

const pilot=createManagerPilot(storage);
const assets=new Map([
  ['/manager/',['index.html','text/html']],['/manager/app.js',['app.js','text/javascript']],
  ['/manager/style.css',['style.css','text/css']],
]);
const server=createServer(async(request,response)=>{
  response.setHeader('Cache-Control','no-store');
  response.setHeader('X-Content-Type-Options','nosniff');
  response.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const url=new URL(request.url,'http://localhost');
  if(request.method==='GET'&&['/','/manager'].includes(url.pathname)){
    response.writeHead(302,{Location:'/manager/'+url.search});response.end();return;
  }
  const asset=assets.get(url.pathname);
  if(asset&&request.method==='GET'){
    response.writeHead(200,{'Content-Type':asset[1]+'; charset=utf-8'});
    response.end(readFileSync(join(directory,asset[0])));return;
  }
  if(url.pathname.startsWith('/api/manager/')){
    const internal=new URL(url.pathname.slice('/api/manager'.length)+url.search,'https://manager-pilot.invalid');
    const options={method:request.method,headers:{'Content-Type':request.headers['content-type']||''}};
    if(request.method==='POST'){options.body=request;options.duplex='half';}
    const result=await pilot.handle(new Request(internal,options),request.headers['x-erp-pilot-role']);
    response.writeHead(result.status,{'Content-Type':'application/json; charset=utf-8'});
    response.end(await result.text());
    return;
  }
  response.writeHead(404);response.end();
});
server.listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/manager/'));
