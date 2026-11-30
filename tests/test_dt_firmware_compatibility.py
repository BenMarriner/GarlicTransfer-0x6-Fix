"""Freeze existing request bytes; these vectors do not prove console support."""

import unittest

from poc.dt_backend import build_power_request_body, power_request_prefix
from poc.dt_download import discovery_versions


# Synthetic public identity, distinct from the captured console/account.
ACCOUNT_ID = "72623859790382856"  # be64 0102030405060708
ACCOUNT_PREFIX = bytes.fromhex(
    "66840dda154e8a113c31dd0ad32f7f3a366a80e8136979d8f5a101d3d29d6f72"
)

# Complete, fixed 88-byte vectors for existing application behavior. Firmware
# 14.00 uses 0x282 here because that is the current builder's choice, not because
# a console-generated 14.00 request has established that value as correct.
VECTORS = (
    ("13600007", 0x130, 2,
     "00112233445500002c010000020000008202000001000000"
     "6e70000000000000000000000000000000000000070060130100000007006013"),
    ("14000039", 0x140, 3,
     "00112233445500002c010000030000008202000001000000"
     "6e70000000000000000000000000000000000000390000140100000039000014"),
    ("14220000", 0x140, 3,
     "00112233445500002c010000030000008402000001000000"
     "6e70000000000000000000000000000000000000000022140100000000002214"),
    ("14230000", 0x140, 3,
     "00112233445500002c010000030000008402000001000000"
     "6e70000000000000000000000000000000000000000023140100000000002314"),
)


class FirmwareRequestRegressionTests(unittest.TestCase):
    def test_existing_request_bytes_are_preserved_across_firmware_profiles(self):
        prefix = power_request_prefix(ACCOUNT_ID)
        self.assertEqual(prefix, ACCOUNT_PREFIX)
        for firmware, _, hardware, suffix in VECTORS:
            with self.subTest(firmware=firmware):
                expected = ACCOUNT_PREFIX + bytes.fromhex(suffix)
                self.assertEqual(len(expected), 88)
                body = build_power_request_body(
                    int(firmware, 16), hardware, "001122334455", prefix,
                )
                self.assertEqual(body, expected)

    def test_discovery_keeps_exact_revision_and_existing_protocol_mapping(self):
        for firmware, protocol, _, _ in VECTORS:
            with self.subTest(firmware=firmware):
                response = (
                    b"HTTP/1.1 200 Ok\nhost-type:PS5\nsystem-version:"
                    + firmware.encode("ascii") + b"\n"
                )
                self.assertEqual(discovery_versions(response),
                                 (protocol, int(firmware, 16)))


if __name__ == "__main__":
    unittest.main()
