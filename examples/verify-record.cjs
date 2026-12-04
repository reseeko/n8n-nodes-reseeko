// Reseeko verdict-record offline verification (Node >= 18, CommonJS). npm i canonicalize@2.1.0 tweetnacl@1.0.3 ; node verify.cjs record.json keys.json
const fs=require('node:fs'), canonicalize=require('canonicalize'), nacl=require('tweetnacl');
const [r,k]=[JSON.parse(fs.readFileSync(process.argv[2],'utf8')),JSON.parse(fs.readFileSync(process.argv[3],'utf8'))];
const bytes=Buffer.from(canonicalize(r.record),'utf8');
const key=k.keys.find(c=>c.kid===r.signature.kid&&c.kty==='OKP'&&c.crv==='Ed25519'); if(!key){console.log('signature=unknown_kid window=unknown key=unknown');process.exit(2);}
const b64=s=>Buffer.from(s.replace(/-/g,'+').replace(/_/g,'/'),'base64');
const sig=nacl.sign.detached.verify(new Uint8Array(bytes),new Uint8Array(b64(r.signature.value)),new Uint8Array(b64(key.x)))?'valid':'invalid';
const t=Date.parse(r.record.observed_at), m=key.reseeko, from=m.valid_from?Date.parse(m.valid_from):null, until=m.valid_until?Date.parse(m.valid_until):null;
const win=(from!==null&&t>=from&&(until===null||t<until))?'inside':'outside';
const state=m.revoked_at?'revoked':(until!==null&&Date.now()>=until?'retired':'active');
console.log(`signature=${sig} window=${win} key=${state}`); process.exit(sig==='valid'&&win==='inside'&&state!=='revoked'?0:1);
