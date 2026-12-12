// Reseeko verdict-record offline verification (Node >= 18, CommonJS). npm i canonicalize@2.1.0 tweetnacl@1.0.3 ; node verify.cjs record.json keys.json
const fs=require('node:fs'), crypto=require('node:crypto'), canonicalize=require('canonicalize'), nacl=require('tweetnacl');
const [r,k]=[JSON.parse(fs.readFileSync(process.argv[2],'utf8')),JSON.parse(fs.readFileSync(process.argv[3],'utf8'))];
const fail=s=>{console.log(`signature=${s} window=unknown key=unknown`);process.exit(2);};
// Records are v1 or v2 from reseeko.com, signed with Ed25519 over RFC 8785 canonical JSON; numbers are safe integers only, anything else is refused, not approximated.
const safe=v=>v===null||typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isSafeInteger(v))||(Array.isArray(v)?v.every(safe):(typeof v==='object'&&Object.values(v).every(safe)));
if(![1,2].includes(r.record.v)||r.record.issuer!=='reseeko.com'||r.signature.alg!=='Ed25519'||!safe(r.record))fail('unsupported_record');
const bytes=Buffer.from(canonicalize(r.record),'utf8');
const key=k.keys.find(c=>c.kid===r.record.kid&&c.kty==='OKP'&&c.crv==='Ed25519'&&c.use==='sig'&&c.alg==='EdDSA'); if(!key)fail('unknown_kid');
const b64=s=>Buffer.from(s.replace(/-/g,'+').replace(/_/g,'/'),'base64');
const sig=nacl.sign.detached.verify(new Uint8Array(bytes),new Uint8Array(b64(r.signature.value)),new Uint8Array(b64(key.x)))?'valid':'invalid';
const t=Date.parse(r.record.observed_at), m=key.reseeko, from=m.valid_from?Date.parse(m.valid_from):null, until=m.valid_until?Date.parse(m.valid_until):null;
const win=(from!==null&&t>=from&&(until===null||t<until))?'inside':'outside';
const state=m.revoked_at?'revoked':(until!==null&&Date.now()>=until?'retired':'active');
// A valid signature still needs an honest envelope: its kid and canonical hash must be those of the signed record.
if(sig==='valid'&&(r.signature.kid!==r.record.kid||r.canonical_sha256!==crypto.createHash('sha256').update(bytes).digest('hex')))fail('envelope_mismatch');
console.log(`signature=${sig} window=${win} key=${state}`); process.exit(sig==='valid'&&win==='inside'&&state!=='revoked'?0:1);
