import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { createSyntheticDemoRoot, reserveSyntheticDemoProfile, openNewSyntheticDemoLedger } from "../../src/main/demoProfile";
import { createSyntheticLogoVault } from "../../src/main/demoLogoVault";

// The vault accepts exactly ONE image: production pins its SHA-256 (src/main/demoLogoVault.ts EXPECTED, the same value
// as demoSeedBootstrap and demoSeedReadback). That image is the synthetic demo logo already committed in this
// repository (resources/demo/demo-logo.png, shipped by the preview build), so the fixture is read from the repo,
// never from a developer folder outside it.
const fixtures=join(__dirname,"..","..","resources","demo","demo-logo.png");
const expected="ce5f0cfbc9e5ad6a275c815b966f3d8b4a47b5c903f299addb2b6d9bdd648881";

/** A VALID, deterministic 8x8 RGB PNG generated here (no file read): a real image the vault must still refuse. */
function generatedPng():Buffer {
  const table=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
  const crc=(b:Buffer)=>{let c=0xffffffff;for(const x of b)c=table[(c^x)&0xff]!^(c>>>8);return (c^0xffffffff)>>>0;};
  const chunk=(type:string,data:Buffer)=>{const t=Buffer.concat([Buffer.from(type,"ascii"),data]);const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const sum=Buffer.alloc(4);sum.writeUInt32BE(crc(t));return Buffer.concat([len,t,sum]);};
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(8,0);ihdr.writeUInt32BE(8,4);ihdr[8]=8;ihdr[9]=2;
  const rows=Buffer.concat(Array.from({length:8},(_,y)=>Buffer.concat([Buffer.from([0]),Buffer.from(Array.from({length:24},(_,i)=>(y*31+i*7)&0xff))])));
  return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk("IHDR",ihdr),chunk("IDAT",deflateSync(rows,{level:9})),chunk("IEND",Buffer.alloc(0))]);
}
function sample() {
  const parent=mkdtempSync(join(process.cwd(),"node_modules","synthetic-logo-vault-"));
  const reservation=reserveSyntheticDemoProfile(createSyntheticDemoRoot(parent));
  const db=openNewSyntheticDemoLedger(reservation);
  const dir=join(reservation.path,"branding");
  mkdirSync(dir);
  const bytes=readFileSync(fixtures);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(expected);
  writeFileSync(join(dir,"synthetic-demo-logo.png"),bytes,{flag:"wx"});
  return {db,dir,bytes};
}
it("freezes only the approved logo into its reserved profile and reuses matching bytes",()=>{
  const {db,dir,bytes}=sample();
  try{
    const vault=createSyntheticLogoVault(db);
    const name=expected.slice(0,32)+".png";
    expect(vault.freeze("synthetic-demo-logo.png")).toBe(name);
    expect(vault.freeze("synthetic-demo-logo.png")).toBe(name);
    expect(readFileSync(join(dir,"frozen",name))).toEqual(bytes);
    expect(vault.freeze("../synthetic-demo-logo.png")).toBeNull();
    expect(vault.freeze("other.png")).toBeNull();
  } finally {db.close();}
});
it("refuses a forged Db and a tampered source image",()=>{
  const db=new Database(":memory:");
  expect(createSyntheticLogoVault(db).freeze("synthetic-demo-logo.png")).toBeNull();
  db.close();
  const sampleDb=sample();
  try{
    writeFileSync(join(sampleDb.dir,"synthetic-demo-logo.png"),Buffer.from("invalid"));
    expect(createSyntheticLogoVault(sampleDb.db).freeze("synthetic-demo-logo.png")).toBeNull();
  } finally {sampleDb.db.close();}
});
it("does not accept an existing frozen file with wrong bytes",()=>{
  const {db,dir}=sample();
  try{
    const frozen=join(dir,"frozen");
    mkdirSync(frozen);
    writeFileSync(join(frozen,expected.slice(0,32)+".png"),Buffer.from("invalid"));
    expect(createSyntheticLogoVault(db).freeze("synthetic-demo-logo.png")).toBeNull();
    expect(readFileSync(join(frozen,expected.slice(0,32)+".png"),"utf8")).toBe("invalid");
  } finally {db.close();}
});
it("refuses a VALID but different PNG in the approved name: the gate is the pinned content hash, not the format",()=>{
  const png=generatedPng();
  expect(png.subarray(0,8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(createHash("sha256").update(png).digest("hex")).not.toBe(expected);
  const {db,dir}=sample();
  try{
    writeFileSync(join(dir,"synthetic-demo-logo.png"),png);
    expect(createSyntheticLogoVault(db).freeze("synthetic-demo-logo.png")).toBeNull();
    expect(()=>readFileSync(join(dir,"frozen",expected.slice(0,32)+".png"))).toThrow();
  } finally {db.close();}
});
