const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const root=path.resolve(__dirname,'..'),dir=path.join(root,'target/local-preview'),publicDir=path.join(dir,'public');
fs.mkdirSync(publicDir,{recursive:true});
fs.writeFileSync(path.join(dir,'entry.jsx'),`import React from 'react';import {createRoot} from 'react-dom/client';import MedicalScribe from '../../frontend-integration/MedicalScribe.jsx';createRoot(document.getElementById('root')).render(<MedicalScribe/>);`);
require(path.join(dir,'node_modules/esbuild')).buildSync({entryPoints:[path.join(dir,'entry.jsx')],bundle:true,nodePaths:[path.join(dir,'node_modules')],outdir:publicDir,loader:{'.png':'dataurl'},define:{'process.env.NODE_ENV':'"development"'}});
fs.writeFileSync(path.join(publicDir,'index.html'),'<!doctype html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI Medical Scribe G5</title><link rel="stylesheet" href="/entry.css"></head><body style="margin:0;background:#f5f9fb"><div id="root"></div><script src="/entry.js"></script></body></html>');
http.createServer((req,res)=>{
 if(req.url.startsWith('/api/v1/scribe/')){
  const origin=req.headers.origin;if(origin&&!['http://127.0.0.1:5173','http://localhost:5173'].includes(origin)){res.writeHead(403);res.end();return;}
  const upstream=http.request({hostname:'127.0.0.1',port:8015,path:req.url,method:req.method,headers:{...req.headers,host:'127.0.0.1:8015'}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
  upstream.setTimeout(380000,()=>upstream.destroy());upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502,{'Content-Type':'application/problem+json'});res.end(JSON.stringify({detail:'Backend indisponible sur le port 8015. Verifiez le demarrage.'}));});req.pipe(upstream);return;
 }
 const file=({'/':'index.html','/entry.js':'entry.js','/entry.css':'entry.css'})[req.url.split('?')[0]];if(!file){res.writeHead(404);res.end();return;}
 res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html; charset=utf-8','Cache-Control':'no-store'});fs.createReadStream(path.join(publicDir,file)).pipe(res);
}).listen(5173,'127.0.0.1',()=>console.log('Interface locale : http://127.0.0.1:5173'));
