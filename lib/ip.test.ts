import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlockedIp } from "./ip.ts";

test("blocks private, loopback, metadata and CGNAT addresses", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.10.5", "172.16.0.1", "169.254.169.254", "100.89.118.10", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test("allows public addresses", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700::1111"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("refuses non-IP strings", () => {
  assert.equal(isBlockedIp("example.com"), true);
});
