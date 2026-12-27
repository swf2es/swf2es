import { BlockList, isIPv4 } from "node:net";

// @swf2es/player-hosts/addresses tells the same, and a test holds this to it, but that package
// brings the whole player with it, which a relay fetched to be run once should not.
const local = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  local.addSubnet(net, bits, "ipv4");
}

// Of IPv6 only 2000::/3 is given out, and of it these lead elsewhere: Teredo, examples and 6to4.
local.addSubnet("2001::", 23, "ipv6");
local.addSubnet("2001:db8::", 32, "ipv6");
local.addSubnet("2002::", 16, "ipv6");
const given = new BlockList();
given.addSubnet("2000::", 3, "ipv6");

/** Whether an IP address is on the internet, rather than this machine's or a local network's. */
export function isPublic(address: string): boolean {
  return isIPv4(address)
    ? !local.check(address, "ipv4")
    : given.check(address, "ipv6") && !local.check(address, "ipv6");
}
