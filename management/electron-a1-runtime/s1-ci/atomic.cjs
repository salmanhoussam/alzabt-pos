'use strict';
// Local synthetic file publication. No Windows durability/ACL qualification.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {bytes}=require('../s1-a1/contract.cjs');
function publishResult(directory,record){const data=bytes(record);if(data.length>262144)throw Error('RESULT_LIMIT');const dest=path.join(directory,'result.json'),tmp=path.join(directory,'.result-'+randomUUID()+'.tmp');let fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.linkSync(tmp,dest);if(!fs.readFileSync(dest).equals(data))throw Error('RESULT_PUBLICATION');fs.unlinkSync(tmp);return dest;}
module.exports={publishResult};
