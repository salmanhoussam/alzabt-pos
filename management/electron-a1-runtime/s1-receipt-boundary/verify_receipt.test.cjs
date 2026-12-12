'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync,sign}=require('node:crypto');
const {bytes,H}=require('../s1-a1/contract.cjs');
const {verifyExpectedReceipt,verifyReceiptBytes}=require('./verify_receipt.cjs');
const key=generateKeyPairSync('ed25519'),other=generateKeyPairSync('ed25519');
const id=k=>H(k.publicKey.export({type:'spki',format:'der'}));
const ledger=Buffer.alloc(32,1).toString('base64url');
function fixture(){const context={ledgerId:ledger,nonce:'synthetic_nonce_0001',planHash:H('plan'),claimHash:H('claim')};const p={schema:3,mode:'SYNTHETIC-S1-CI',context,status:'SYNTHETIC_CONTRACT_PASS',runtime:'NOT-RUN',reason:null,action:'FINISH',evidenceHash:H('export'),leaseHash:H('lease'),retentionHash:H('retained'),claimedAt:20,completedAt:50,requestedAt:60};const expected={context:structuredClone(context),status:p.status,reason:p.reason,evidenceHash:p.evidenceHash,leaseHash:p.leaseHash,retentionHash:p.retentionHash,startedAt:10,claimedAt:20,completedAt:50,requestedAt:60,receiptKeyId:id(key)};return {p,expected};}
function signed(p,k=key){return {payload:p,signature:sign(null,bytes(p),k.privateKey).toString('base64')};}
function run(mutate=()=>{},k=key){const f=fixture();mutate(f);return verifyExpectedReceipt(signed(f.p,k),k.publicKey,f.expected);}
test('exact independently expected host facts and Ed25519 signature',()=>assert.equal(run().status,'SYNTHETIC_RECEIPT_VERIFIED'));
for(const reason of ['PROCESS_FAILURE','STDERR_POLICY','EVIDENCE_LIMIT'])test('verified failure '+reason,()=>assert.equal(run(({p,expected:e})=>{p.status=e.status='SYNTHETIC_FAIL';p.reason=e.reason=reason;}).runtime,'NOT-RUN'));
test('different expected ledger with valid signature',()=>assert.throws(()=>run(({expected:e})=>e.context.ledgerId=Buffer.alloc(32,2).toString('base64url')),/LEDGER_BINDING/));
for(const field of ['nonce','planHash','claimHash'])test('different signed '+field,()=>assert.throws(()=>run(({p})=>p.context[field]=field==='nonce'?'other_nonce_000001':H('different')),/RECEIPT_CONTEXT/));
for(const field of ['evidenceHash','leaseHash','retentionHash'])test('different signed '+field,()=>assert.throws(()=>run(({p})=>p[field]=H('different')),/RECEIPT_FACT_BINDING/));
test('guest P9 timestamp not host containment time',()=>assert.throws(()=>run(({p})=>p.completedAt=40),/RECEIPT_TIME_BINDING/));
test('claim time mismatch',()=>assert.throws(()=>run(({p})=>p.claimedAt=21),/RECEIPT_TIME_BINDING/));
test('request time mismatch',()=>assert.throws(()=>run(({p})=>p.requestedAt=61),/RECEIPT_TIME_BINDING/));
test('receipt time order',()=>assert.throws(()=>run(({p})=>p.completedAt=19),/RECEIPT_TIME/));
test('independent start after claim',()=>assert.throws(()=>run(({expected:e})=>e.startedAt=21),/RECEIPT_TIME/));
test('untrusted key despite valid signature',()=>assert.throws(()=>run(()=>{},other),/RECEIPT_KEY/));
test('signature wrong key',()=>{const f=fixture();assert.throws(()=>verifyExpectedReceipt(signed(f.p,other),key.publicKey,f.expected),/RECEIPT_SIGNATURE/);});
test('edited payload after signing',()=>{const f=fixture(),r=signed(f.p);r.payload.evidenceHash=H('changed');assert.throws(()=>verifyExpectedReceipt(r,key.publicKey,f.expected),/RECEIPT_SIGNATURE/);});
test('noncanonical base64 signature',()=>{const f=fixture(),r=signed(f.p);r.signature=r.signature.slice(0,-2);assert.throws(()=>verifyExpectedReceipt(r,key.publicKey,f.expected),/RECEIPT_SIGNATURE/);});
test('extra signed field',()=>assert.throws(()=>run(({p})=>p.finished=60),/RECEIPT_SCHEMA/));
test('missing signed retention',()=>assert.throws(()=>run(({p})=>delete p.retentionHash),/RECEIPT_SCHEMA/));
test('no runtime receipt accepted',()=>assert.throws(()=>run(({p})=>p.runtime='RUN'),/RECEIPT_SCHEMA/));
test('no synthetic eligibility conversion',()=>assert.throws(()=>run(({p})=>p.status='SYNTHETIC_ELIGIBLE'),/RECEIPT_SCHEMA/));
test('no invented quarantine receipt',()=>assert.throws(()=>run(({p})=>{p.status='SYNTHETIC_QUARANTINE';p.reason='CLOCK_REGRESSION';}),/RECEIPT_SCHEMA/));
test('valid failure contradicting expected pass',()=>assert.throws(()=>run(({p})=>{p.status='SYNTHETIC_FAIL';p.reason='PROCESS_FAILURE';}),/RECEIPT_FACT_BINDING/));
test('missing external expected facts',()=>assert.throws(()=>run(({expected:e})=>delete e.retentionHash),/EXPECTED_FACTS/));
test('unknown expected failure',()=>assert.throws(()=>run(({expected:e})=>{e.status='SYNTHETIC_FAIL';e.reason='other';}),/EXPECTED_FACTS/));
test('no acceptance of PASS with failure reason',()=>assert.throws(()=>run(({p})=>p.reason='PROCESS_FAILURE'),/RECEIPT_SCHEMA/));

test('canonical receipt bytes verified and hash bound to exact input',()=>{const f=fixture(),raw=bytes(signed(f.p));assert.equal(verifyReceiptBytes(raw,key.publicKey,f.expected).receiptHash,H(raw));});
test('duplicate JSON key even with valid underlying signature',()=>{const f=fixture(),raw=bytes(signed(f.p));const altered=Buffer.from(raw.toString().replace('"schema":3','"schema":3,"schema":3'));assert.throws(()=>verifyReceiptBytes(altered,key.publicKey,f.expected),/RECEIPT_CANONICAL/);});
test('whitespace or trailing newline not canonical',()=>{const f=fixture();assert.throws(()=>verifyReceiptBytes(Buffer.concat([bytes(signed(f.p)),Buffer.from('\n')]),key.publicKey,f.expected),/RECEIPT_CANONICAL/);});
test('truncated receipt bytes',()=>{const f=fixture();assert.throws(()=>verifyReceiptBytes(bytes(signed(f.p)).subarray(0,-1),key.publicKey,f.expected),/RECEIPT_CANONICAL/);});
test('invalid UTF8',()=>{const f=fixture();assert.throws(()=>verifyReceiptBytes(Buffer.from([0xff,0xfe]),key.publicKey,f.expected),/RECEIPT_CANONICAL/);});
test('oversized and empty input',()=>{const f=fixture();for(const raw of [Buffer.alloc(65537),Buffer.alloc(0)])assert.throws(()=>verifyReceiptBytes(raw,key.publicKey,f.expected),/RECEIPT_BYTES/);});
test('BOM rejected',()=>{const f=fixture();assert.throws(()=>verifyReceiptBytes(Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),bytes(signed(f.p))]),key.publicKey,f.expected),/RECEIPT_CANONICAL/);});
test('negative zero expected start refused',()=>assert.throws(()=>run(({expected:e})=>e.startedAt=-0),/RECEIPT_TIME/));
