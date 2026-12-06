// Minimal Upstash-REST-compatible shim over a real redis-server (RESP), for tests.
import http from "node:http"; import net from "node:net";
const RPORT = +process.env.RPORT, HPORT = +process.env.HPORT;
function enc(cmd){return "*"+cmd.length+"\r\n"+cmd.map(a=>{a=String(a);return "$"+Buffer.byteLength(a)+"\r\n"+a+"\r\n"}).join("")}
function parse(buf,i=0){const t=buf[i];let e=buf.indexOf("\r\n",i);const line=buf.slice(i+1,e).toString();i=e+2;
 if(t===43)return[{result:line},i]; if(t===45)return[{error:line},i]; if(t===58)return[{result:Number(line)},i];
 if(t===36){const n=+line;if(n<0)return[{result:null},i];if(buf.length<i+n+2)throw 0;return[{result:buf.slice(i,i+n).toString()},i+n+2]}
 if(t===42){const n=+line;if(n<0)return[{result:null},i];const out=[];for(let k=0;k<n;k++){const[r,j]=parse(buf,i);out.push(r.result);i=j}return[{result:out},i]} throw 0}
function run(cmds){return new Promise((ok,ko)=>{const s=net.connect(RPORT,"127.0.0.1");let buf=Buffer.alloc(0);
 s.on("data",d=>{buf=Buffer.concat([buf,d]);try{let i=0,res=[];for(let k=0;k<cmds.length;k++){const[r,j]=parse(buf,i);res.push(r);i=j}s.end();ok(res)}catch(e){}});
 s.on("error",ko);s.write(cmds.map(enc).join(""))})}
http.createServer((req,res)=>{let b="";req.on("data",d=>b+=d);req.on("end",async()=>{
 if(req.headers.authorization!=="Bearer test-token"){res.writeHead(401);return res.end('{"error":"Unauthorized"}')}
 const body=JSON.parse(b); if(req.url==="/pipeline"){const r=await run(body);res.end(JSON.stringify(r))}
 else{const[r]=await run([body]);res.writeHead(r.error?400:200);res.end(JSON.stringify(r))}})}).listen(HPORT,()=>console.log("shim up"));
