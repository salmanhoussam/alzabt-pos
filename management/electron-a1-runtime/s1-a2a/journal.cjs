'use strict';
// Local Linux synthetic persistence only. Single writer, trusted filesystem and
// process identity. No service, anti-rollback anchor, power-loss qualification.
const fs=require('node:fs'),path=require('node:path');
const {randomUUID,createPublicKey,sign,verify}=require('node:crypto');
const {bytes,H}=require('../s1-a1/contract.cjs');
class Refusal extends Error{}
const need=(ok,why)=>{if(!ok)throw new Refusal(why);};
const exact=(x,k)=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const time=x=>Number.isSafeInteger(x)&&x>=0&&!Object.is(x,-0);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const publicId=k=>{need(k?.type==='public'&&k.asymmetricKeyType==='ed25519','TRUST_KEY');return H(k.export({type:'spki',format:'der'}));};
const privatePublic=k=>{need(k?.type==='private'&&k.asymmetricKeyType==='ed25519','TRUST_KEY');return createPublicKey(k);};
const signed=(payload,key)=>({payload,signature:sign(null,bytes(payload),key).toString('base64')});
function checked(r,key){publicId(key);need(exact(r,['payload','signature'])&&typeof r.signature==='string'&&r.signature.length===88,'JOURNAL_SIGNATURE');const s=Buffer.from(r.signature,'base64');need(s.length===64&&s.toString('base64')===r.signature&&verify(null,bytes(r.payload),key,s),'JOURNAL_SIGNATURE');return r.payload;}
const platform=()=>need(process.platform==='linux','STORAGE_PLATFORM_UNQUALIFIED');
function dir(root){platform();root=path.resolve(root);let s;try{s=fs.lstatSync(root);}catch(e){if(e.code==='ENOENT')throw new Refusal('JOURNAL_ROOT_MISSING');throw e;}need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&fs.realpathSync(root)===root,'JOURNAL_ROOT');return root;}
function syncDir(root){const fd=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
const LIMIT=256*1024,MAX_EVENTS=4096,ZERO='0'.repeat(64);
function read(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);need(s.isFile()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&s.size>0&&s.size<=LIMIT,'JOURNAL_FILE');const b=fs.readFileSync(fd);need(b.length===s.size,'JOURNAL_FILE');const r=JSON.parse(b.toString('utf8'));need(bytes(r).equals(b),'JOURNAL_CANONICAL');return r;}finally{fs.closeSync(fd);}}
function publish(root,name,record){const b=bytes(record);need(b.length<=LIMIT,'JOURNAL_LIMIT');const tmp=path.join(root,'.pending-'+randomUUID());let fd;try{fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,b);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.linkSync(tmp,path.join(root,name));syncDir(root);try{if(!bytes(read(path.join(root,name))).equals(b))throw new Error("JOURNAL_READBACK");}catch(e){throw new Error("JOURNAL_PUBLICATION_UNCERTAIN",{cause:e});}}finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp)){fs.unlinkSync(tmp);syncDir(root);}}}
function initialize(root,identity,key){platform();root=path.resolve(root);dir(path.dirname(root));fs.mkdirSync(root,{mode:0o700});syncDir(path.dirname(root));publish(root,'identity.json',signed(identity,key));return root;}
function journal(root,identity,key){root=dir(root);const pub=privatePublic(key);need(bytes(checked(read(path.join(root,'identity.json')),pub)).equals(bytes(identity)),'JOURNAL_IDENTITY');const id=H(bytes(identity));
  function load(){const names=fs.readdirSync(root).filter(x=>x!=='identity.json'&&x!=='.writer').sort();need(names.length<=MAX_EVENTS,'JOURNAL_LIMIT');let prev=ZERO;const out=[];for(let i=0;i<names.length;i++){const name=String(i+1).padStart(8,'0')+'.json';need(names[i]===name,'JOURNAL_SEQUENCE');const r=read(path.join(root,name)),p=checked(r,pub);need(exact(p,['schema','journal','seq','prev','event'])&&p.schema===3&&p.journal===id&&p.seq===i+1&&p.prev===prev,'JOURNAL_CHAIN');prev=H(bytes(r));out.push({event:p.event,hash:prev});}return out;}
  function append(prior,event){need(prior.length<MAX_EVENTS,'JOURNAL_LIMIT');const seq=prior.length+1,p={schema:3,journal:id,seq,prev:prior.at(-1)?.hash??ZERO,event};const r=signed(p,key);publish(root,String(seq).padStart(8,'0')+'.json',r);return H(bytes(r));}
  return {load,append};
}
// A crashed writer leaves a durable lock: no stale-lock deletion or automatic
// recovery. Ordinary validated refusals release it; uncertain I/O errors don't.
function withWriter(root,fn){root=dir(root);const lock=path.join(root,'.writer');try{fs.mkdirSync(lock,{mode:0o700});}catch(e){if(e.code==='EEXIST')throw new Refusal('WRITER_UNRESOLVED');throw e;}syncDir(root);let release=false;try{const result=fn();release=true;return result;}catch(e){if(e instanceof Refusal)release=true;throw e;}finally{if(release){fs.rmdirSync(lock);syncDir(root);}}}
module.exports={Refusal,need,exact,time,hex,publicId,privatePublic,signed,checked,dir,initialize,journal,withWriter};
