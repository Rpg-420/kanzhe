import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

const deniedV4 = new BlockList();
const deniedV6 = new BlockList();
// Node represents IPv4 addresses as mapped IPv6 internally. Keep the lists
// separate: denying ::ffff:0:0/96 in a shared list would deny every public IPv4.
for (const [net, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) deniedV4.addSubnet(net,bits,'ipv4');
for (const [net,bits] of [['::',128],['::1',128],['::ffff:0:0',96],['64:ff9b::',96],['64:ff9b:1::',48],['100::',64],['2001::',32],['2001:db8::',32],['2002::',16],['fc00::',7],['fe80::',10],['fec0::',10],['ff00::',8]]) deniedV6.addSubnet(net,bits,'ipv6');
export function publicAddress(address) {
  const ip = address.replace(/^\[|\]$/g,'');
  const family = isIP(ip);
  if (family === 4) return !deniedV4.check(ip, 'ipv4');
  if (family === 6) return !deniedV6.check(ip, 'ipv6');
  return false;
}
export function checkedTarget(raw, allowed) {
  const url = new URL(raw);
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port || !allowed(url.hostname) || (isIP(url.hostname.replace(/^\[|\]$/g,'')) && !publicAddress(url.hostname))) throw new Error('disallowed relay target');
  return url;
}
export function pinnedLookup(host, options, callback) {
  dns.lookup(host, { all: true }, (error, answers) => {
    if (error) return callback(error);
    if (!answers.length || answers.some((a) => !publicAddress(a.address))) return callback(new Error('nonpublic relay address'));
    const family = typeof options === 'object' ? options.family : 0;
    const chosen = answers.find((a) => !family || a.family === family);
    if (!chosen) return callback(new Error('no address in family'));
    if (options?.all) callback(null, answers);
    else callback(null, chosen.address, chosen.family);
  });
}
export async function guardedRequest(raw, headers, signal, allowed, requestImpl) {
  let target = checkedTarget(raw, allowed);
  for (let hop = 0; hop <= 4; hop += 1) {
    const transport = requestImpl ?? (target.protocol === 'https:' ? https.request : http.request);
    const response = await new Promise((resolve, reject) => {
      const request = transport(target, { headers, signal, lookup: pinnedLookup, agent: false }, resolve);
      request.on('error', reject);
      request.end();
    });
    if (response.statusCode < 300 || response.statusCode >= 400) return response;
    const location = response.headers.location;
    response.destroy();
    if (!location || hop === 4) throw new Error('relay redirect limit');
    target = checkedTarget(new URL(location, target).href, allowed);
  }
  throw new Error('unreachable');
}
