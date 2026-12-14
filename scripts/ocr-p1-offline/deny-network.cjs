// Test-process preload: deny network in the main process and inherited workers.
// This is not an OS sandbox or a production security boundary.
const Module = require("node:module");
const deny = () => { throw new Error("OCR_P1_NETWORK_DENIED"); };
const reject = async () => { throw new Error("OCR_P1_NETWORK_DENIED"); };
const net = require("node:net");
net.connect = deny;
net.createConnection = deny;
net.Socket.prototype.connect = deny;
for (const name of ["node:http", "node:https"]) {
  const m = require(name);
  m.request = deny;
  m.get = deny;
}
const dns = require("node:dns");
for (const name of ["lookup", "resolve", "resolve4", "resolve6", "reverse"]) dns[name] = deny;
if (dns.promises) for (const name of ["lookup", "resolve", "resolve4", "resolve6", "reverse"]) dns.promises[name] = reject;
globalThis.fetch = reject;
const load = Module._load;
Module._load = function(specifier, parent, isMain) {
  if (specifier === "node-fetch") return Object.assign(reject, { default: reject });
  return load.call(this, specifier, parent, isMain);
};
