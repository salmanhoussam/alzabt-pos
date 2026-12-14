import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase,schemaVersion,verifyAppliedMigrations,type Db} from './src/persistence/db'
import {MIGRATIONS} from './src/persistence/migrations'
import {insertLegacySale,insertLegacyVoid} from './tests/helpers/legacyLedger'
const dir=mkdtempSync(join(tmpdir(),'w4-synthetic-'))
const file=join(dir,'ledger.db')
function facts(d:Db,version:number){
  assert.equal(schemaVersion(d),version)
  assert.equal(d.pragma('integrity_check',{simple:true}),'ok')
  assert.deepEqual(d.pragma('foreign_key_check'),[])
  const sales=d.prepare('SELECT id,receipt_number,currency,total_minor,payment_method FROM sales ORDER BY receipt_number').all()
  const voids=d.prepare('SELECT id,sale_id,reason FROM voids ORDER BY id').all()
  const net=d.prepare('SELECT SUM(total_minor) FROM sales WHERE id NOT IN (SELECT sale_id FROM voids)').pluck().get()
  assert.equal(sales.length,2)
  assert.equal(voids.length,1)
  assert.equal(Number(net),500)
  const result=JSON.stringify({sales,voids,net},(_,v)=>typeof v==='bigint'?String(v):v)
  console.log('W4',version,result)
  return result
}
try {
  assert.equal(MIGRATIONS.length,22)
  const seed=openDatabase(file,MIGRATIONS.slice(0,2))
  let expected:string
  try {
    insertLegacySale(seed,{id:'w4-sale-one',receiptNumber:1,lines:[{productId:'prod-0001',sku:'SYN-ESP',productName:'Espresso',quantity:2,unitPriceMinor:250}]})
    insertLegacySale(seed,{id:'w4-sale-two',receiptNumber:2,paymentMethod:'card',lines:[{productId:'prod-0002',sku:'SYN-WAT',productName:'Water 500ml',quantity:1,unitPriceMinor:100}]})
    insertLegacyVoid(seed,'w4-sale-two')
    expected=facts(seed,2)
  }finally{seed.close()}
  for(const phase of ['upgrade','reopen']){
    const db=openDatabase(file,MIGRATIONS,{fileMustExist:true})
    try{verifyAppliedMigrations(db);assert.equal(facts(db,22),expected);console.log(phase,'PASS')}
    finally{db.close()}
  }
}finally{rmSync(dir,{recursive:true,force:true})}
