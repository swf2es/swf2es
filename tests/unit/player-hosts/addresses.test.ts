// Where an address is (packages/player-hosts/src/addresses.ts), in every form
// an IPv4 address takes inside an IPv6 one, and the ports never reached.
import assert from "node:assert/strict";
import * as net from "node:net";
import { test } from "node:test";
import { addressClass, badPort, isIPv4, isIPv6, namesHost } from "@swf2es/player-hosts/addresses";

test("addresses are this machine, a private network, the internet, or nowhere", () => {
  const cases: [string, string | null][] = [
    ["127.0.0.1", "loopback"],
    ["127.255.0.9", "loopback"],
    ["::1", "loopback"],
    ["[::1]", "loopback"],
    ["10.1.2.3", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["172.32.0.1", "public"],
    ["192.168.1.1", "private"],
    ["169.254.169.254", "private"],
    ["100.64.0.1", "private"],
    ["fc00::1", "private"],
    ["fd12:3456::1", "private"],
    ["fe80::1", "private"],
    ["fe80::1%eth0", "private"],
    ["fec0::1", "private"],
    ["2001:db8::1", "private"],
    // Teredo hides its IPv4 address: private, as it may be anything.
    ["2001:0:4136:e378::1", "private"],
    ["64:ff9b:1::1", "private"],
    ["93.184.216.34", "public"],
    ["2606:4700::1111", "public"],
    ["0.0.0.0", null],
    ["0.1.2.3", null],
    ["::", null],
    ["224.0.0.1", null],
    ["239.255.255.250", null],
    ["255.255.255.255", null],
    ["240.0.0.1", null],
    ["ff02::1", null],
    ["100::1", null],
    ["not an address", null],
    ["localhost", null],
  ];
  for (const [address, expected] of cases) {
    assert.equal(addressClass(address), expected, address);
  }
});

test("an IPv4 address inside an IPv6 one is that IPv4 address", () => {
  for (const [v4, expected] of [
    ["127.0.0.1", "loopback"],
    ["10.0.0.1", "private"],
    ["169.254.169.254", "private"],
    ["8.8.8.8", "public"],
    ["0.0.0.0", null],
  ] as const) {
    const [a, b, c, d] = v4.split(".").map(Number);
    const hex = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    const sixToFour = `2002:${hex}::1`;
    for (const form of [
      // Mapped, dotted and in hex.
      `::ffff:${v4}`,
      `::ffff:${hex}`,
      `0:0:0:0:0:ffff:${v4}`,
      // Translated, RFC 2765.
      `::ffff:0:${v4}`,
      `::ffff:0:${hex}`,
      // Compatible, deprecated.
      `::${v4}`,
      // NAT64's well-known prefix.
      `64:ff9b::${v4}`,
      `64:ff9b::${hex}`,
      // 6to4.
      sixToFour,
    ]) {
      // ::0.0.0.0 is :: itself, and ::0.0.0.1 would be ::1: both said above.
      if (form === "::0.0.0.0") {
        continue;
      }

      assert.equal(addressClass(form), expected, form);
    }
  }
});

test("the Fetch standard's bad ports are never reached", () => {
  for (const port of [25, 22, 6667, 10080, 1]) {
    assert.equal(badPort(port), true, String(port));
  }

  for (const port of [80, 443, 8080, 843, 5000]) {
    assert.equal(badPort(port), false, String(port));
  }
});

/** Both held to Node's: a string one takes and the other does not would be placed as no address. */
function asNode(text: string): void {
  assert.equal(isIPv4(text), net.isIPv4(text), `isIPv4(${JSON.stringify(text)})`);
  assert.equal(isIPv6(text), net.isIPv6(text), `isIPv6(${JSON.stringify(text)})`);
}

test("isIPv4 and isIPv6 judge as Node's, the odd forms too", () => {
  for (const text of [
    // None, or not whole.
    ...["", ".", ":", "::", ":::", "1", "1.2.3", "1.2.3.4.5", "1.2.3.", ".1.2.3", "1..2.3"],
    // Numbers in the forms inet_aton takes and Node does not.
    ...["01.2.3.4", "1.2.3.04", "00.0.0.0", "0x7f.0.0.1", "0177.0.0.1", "2130706433", "127.1"],
    ...["1.2.3.256", "1.2.3.999", "1.2.3.1000", "1.2.3.-4", "1.2.3.+4", "1.2.3.4e0", "1.2.3.٤"],
    ...[
      " 1.2.3.4",
      "1.2.3.4 ",
      "1.2.3.4\n",
      "\n::1",
      "::1\n",
      "::1 ",
      "1.2.3.4%eth0",
      "1.2.3.4:80",
    ],
    // Shortened, by "::" for one group, for none, and twice.
    ...["::1", "1::", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7::", "::2:3:4:5:6:7:8", "1::3:4:5:6:7:8"],
    ...["1:2:3:4:5:6:7:8::", "::1:2:3:4:5:6:7:8", "1:2:3:4::5:6:7:8", "1::2::3", "1:::2", "1::2:"],
    ...[":1::2", ":1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7:", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9"],
    // Groups' digits: leading zeros to four, either case, and none but hex.
    ...["0001::", "00001::", "FE80::AbC", "fe80::g", "::12345", "::-1", "::+1", "::0x1"],
    // IPv4 inside IPv6, last and nowhere else.
    ...["::1.2.3.4", "::ffff:1.2.3.4", "::ffff:0:1.2.3.4", "64:ff9b::1.2.3.4", "::ffff:01.2.3.4"],
    ...["1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5::1.2.3.4", "1:2:3:4:5:6::1.2.3.4", "1:2:3:4:5:1.2.3.4"],
    ...[
      "1:2:3:4:5:6:7:1.2.3.4",
      "1.2.3.4::",
      "::1.2.3.4:5",
      "1.2.3.4::1",
      "::1.2.3",
      "::1.2.3.256",
    ],
    ...["::ffff:1.2.3.4.5", "::ffff:", "::1.2.3.4\n"],
    // Zones, and brackets, which are a URL's.
    ...["fe80::1%eth0", "fe80::1%", "::%1", "%eth0", "::1%%", "::1%a%b", "::1%25eth0", "::1%a_b"],
    ...["::1%a b", "::1%1.2.3.4", "::1%::", "::1.2.3.4%eth0", "::ffff:1.2.3.4%", "1:2%3::"],
    ...["[::1]", "[1.2.3.4]", "[::1", "::1]", "[::1]:80", "localhost", "a.b.c.d", "::localhost"],
  ]) {
    asNode(text);
  }

  // And whatever else their pieces make, the same each run.
  const pieces = [
    ...[":", ":", "::", ".", "%", "0", "1", "00", "9", "10", "255", "256", "ffff", "F", "12345"],
    ...["1.2.3.4", "127.0.0.1", "0:0:0:0", "1:2:3", "fe80", "eth0", "[", "]", " ", "g", "-"],
  ];
  let seed = 1;
  let taken = 0;
  for (let i = 0; i < 200_000; i++) {
    let text = "";
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    for (let left = 1 + ((seed >>> 16) % 9); left > 0; left--) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      text += pieces[(seed >>> 16) % pieces.length];
    }

    asNode(text);
    taken += Number(net.isIP(text) !== 0);
  }

  assert.ok(taken > 1000, `only ${taken} of them were addresses`);
});

test("a pattern names a host, or a domain and all below it", () => {
  for (const host of ["example.com", "a.example.com", "a.b.example.com"]) {
    assert.ok(namesHost("*.example.com", host), host);
  }

  for (const host of ["badexample.com", "example.com.test", "com", ""]) {
    assert.ok(!namesHost("*.example.com", host), host);
  }

  assert.ok(namesHost("example.com", "example.com"));
  assert.ok(!namesHost("example.com", "a.example.com"));
});
