import hashlib
import io
import json
import sqlite3
import struct
import sys
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from pathlib import Path
from unittest.mock import MagicMock, patch

from poc import dt_diagnose
from poc.dt_backend import build_power_request_body, power_request_prefix


ACCOUNT_ID = "72623859790382856"
HOST_ID = "001122334455"
DISCOVERY = (
    b"HTTP/1.1 200 Ok\nhost-id:001122334455\nhost-name:private-console-name\n"
    b"system-version:14000039\n"
)
DUAL_STACK_DISCOVERY = DISCOVERY + b"host-address:fe800000000000000000000000001234\n"


class DiagnosticProbeTests(unittest.TestCase):
    def options(self, **overrides):
        return {
            "clientHost": "192.0.2.123", "oracleHost": "127.0.0.1",
            "oraclePort": 9022, "interface": "Ethernet",
            "accountId": ACCOUNT_ID, "consoleState": "home",
            "menuState": "update-required", **overrides,
        }

    def run_probe(self, options=None, result=6, response_body=b"", response_error=None,
                  discovery=DISCOVERY):
        channel = MagicMock()
        channel.request.return_value = 1
        channel.response.return_value = (result, response_body)
        channel.response.side_effect = response_error
        output = io.StringIO()
        with patch.object(dt_diagnose, "launch_console", return_value=discovery) as launch, \
             patch.object(dt_diagnose, "DtChannel", return_value=channel) as channel_factory, \
             redirect_stdout(output):
            status = dt_diagnose.diagnose(options if options is not None else self.options())
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        return status, events, output.getvalue(), channel, channel_factory, launch

    def test_immediate_0x6_is_recorded_as_initial_rejection_and_socket_closes(self):
        status, events, raw, channel, channel_factory, launch = self.run_probe(response_body=b"private-reply")
        self.assertEqual(status, 1)
        result = next(e for e in events if e["event"] == "probe-result")
        self.assertEqual(result["result"], 6)
        self.assertEqual(result["outcome"], "rejected")
        self.assertEqual(result["response_stage"], "initial")
        self.assertEqual(result["response_body_size"], len(b"private-reply"))
        self.assertGreaterEqual(result["elapsed_ms"], 0)
        self.assertEqual(channel.request.call_count, 1)
        self.assertEqual(channel.request.call_args.args[0], 0x91)
        channel.response.assert_called_once_with(0x91, 1, max_body_size=4096)
        channel.close.assert_called_once_with()
        self.assertEqual(channel_factory.call_args.args[1], 1004)
        self.assertEqual(launch.call_args.kwargs, {"diagnostics": dt_diagnose.emit_diagnostic})
        self.assertTrue(all(event["type"] == "diagnostic" for event in events))
        for secret in (ACCOUNT_ID, HOST_ID, "192.0.2.123", "127.0.0.1", "Ethernet",
                       "private-console-name", "private-reply", power_request_prefix(ACCOUNT_ID).hex()):
            self.assertNotIn(secret, raw)

    def test_waiting_and_accepted_stop_without_power_wait_or_additional_commands(self):
        for result, outcome in ((33, "waiting-for-power"), (0, "accepted")):
            with self.subTest(result=result):
                status, events, _, channel, _, _ = self.run_probe(result=result)
                self.assertEqual(status, 0)
                self.assertEqual(next(e["outcome"] for e in events if e["event"] == "probe-result"), outcome)
                self.assertEqual(channel.request.call_count, 1)
                channel.response.assert_called_once_with(0x91, 1, max_body_size=4096)
                channel.close.assert_called_once_with()

    def test_1400_probe_uses_normal_builder_and_discovery_protocol_unchanged(self):
        status, events, _, channel, factory, _ = self.run_probe()
        expected = build_power_request_body(
            0x14000039, 3, HOST_ID, power_request_prefix(ACCOUNT_ID),
        )
        self.assertEqual(status, 1)
        self.assertEqual(channel.request.call_args.args, (0x91, expected))
        self.assertEqual(factory.call_args.kwargs["version"], 0x140)
        self.assertEqual(len(expected), 88)
        self.assertEqual(struct.unpack_from("<I", expected, 48)[0], 0x282)
        self.assertEqual(struct.unpack_from("<I", expected, 76)[0], 0x14000039)
        self.assertEqual(struct.unpack_from("<I", expected, 84)[0], 0x14000039)
        request = next(e for e in events if e["event"] == "power-request")
        self.assertEqual(request["hardware_source"], "default-guess")
        self.assertEqual(request["transport_family"], "ipv4")

    def test_ipv4_ipv6_comparison_changes_command_address_only(self):
        for result in (6, 33):
            with self.subTest(result=result):
                runs = []
                for prefer_ipv6, expected_host, family in (
                    (False, "192.0.2.123", "ipv4"),
                    (True, "fe80::1234%12", "ipv6"),
                ):
                    # A numeric scope must not depend on interface-name lookup
                    # or the host running this offline test.
                    with patch("socket.if_nametoindex") as name_lookup:
                        run = self.run_probe(
                            self.options(interface="12", preferIpv6=prefer_ipv6, hardware=3),
                            result=result, discovery=DUAL_STACK_DISCOVERY,
                        )
                    status, events, raw, channel, factory, launch = run
                    self.assertEqual(status, 0 if result == 33 else 1)
                    name_lookup.assert_not_called()
                    launch.assert_called_once_with(
                        "192.0.2.123", diagnostics=dt_diagnose.emit_diagnostic,
                    )
                    factory.assert_called_once_with(
                        expected_host, 1004, "127.0.0.1", 9022,
                        version=0x140, diagnostics=dt_diagnose.emit_diagnostic,
                    )
                    # No explicit local_psk argument: both families retain the
                    # normal PPR oracle path rather than changing the KDF too.
                    self.assertNotIn("local_psk", factory.call_args.kwargs)
                    self.assertEqual(len(factory.call_args.args), 4)
                    channel.request.assert_called_once()
                    self.assertEqual(channel.request.call_args.args[0], 0x91)
                    channel.response.assert_called_once_with(0x91, 1, max_body_size=4096)
                    channel.close.assert_called_once_with()
                    request = next(e for e in events if e["event"] == "power-request")
                    self.assertEqual(request["transport_family"], family)
                    self.assertEqual(request["hardware_source"], "explicit")
                    self.assertNotIn("fe80::1234", raw)
                    self.assertNotIn("192.0.2.123", raw)
                    runs.append(run)

                # Same discovery bytes, account and hardware must produce the
                # exact same 88-byte request across the two command addresses.
                ipv4_request = runs[0][3].request.call_args.args
                ipv6_request = runs[1][3].request.call_args.args
                self.assertEqual(ipv4_request, ipv6_request)
                self.assertEqual(len(ipv4_request[1]), 88)
                summaries = [
                    {k: v for k, v in next(e for e in run[1] if e["event"] == "power-request").items()
                     if k != "transport_family"}
                    for run in runs
                ]
                self.assertEqual(summaries[0], summaries[1])

    def test_ipv6_preference_without_usable_scope_reports_ipv4_fallback(self):
        for scope in ("", "0", "missing-interface"):
            with self.subTest(scope=scope), \
                 patch("socket.if_nametoindex", side_effect=OSError("private-interface")):
                status, events, raw, channel, factory, launch = self.run_probe(
                    self.options(interface=scope, preferIpv6=True), discovery=DUAL_STACK_DISCOVERY,
                )
                self.assertEqual(status, 1)
                self.assertEqual(factory.call_args.args[:2], ("192.0.2.123", 1004))
                factory.assert_called_once()
                launch.assert_called_once_with(
                    "192.0.2.123", diagnostics=dt_diagnose.emit_diagnostic,
                )
                request = next(e for e in events if e["event"] == "power-request")
                self.assertEqual(request["transport_family"], "ipv4")
                channel.request.assert_called_once()
                self.assertEqual(channel.request.call_args.args[0], 0x91)
                channel.response.assert_called_once_with(0x91, 1, max_body_size=4096)
                channel.close.assert_called_once_with()
                self.assertNotIn("private-interface", raw)
                self.assertNotIn("fe80::1234", raw)

    def test_response_errors_are_sanitized_and_cleanup_is_guaranteed(self):
        for error in (EOFError("private-account-identifier"),
                      TimeoutError("192.0.2.123"),
                      ValueError("private-response-body")):
            with self.subTest(error=type(error).__name__):
                status, events, raw, channel, _, _ = self.run_probe(response_error=error)
                self.assertEqual(status, 2)
                self.assertTrue(any(e["event"] == "probe-error" and e["phase"] == "response" for e in events))
                self.assertNotIn(str(error), raw)
                channel.close.assert_called_once_with()

    def test_missing_identity_and_unsupported_scope_options_fail_before_network(self):
        cases = [{k: v for k, v in self.options().items() if k != "accountId"}]
        cases.extend(self.options(**{key: True}) for key in (
            "skipPower", "skipLaunch", "metadataOnly", "disconnect", "localPsk",
        ))
        cases.extend((self.options(consoleState="private note"),
                      self.options(menuState="private note"),
                      self.options(accountId=int(ACCOUNT_ID)),
                      self.options(accountId="18446744073709551616"),
                      self.options(hardware=4),
                      self.options(approvalPrefixPath="private.bin")))
        for options in cases:
            with self.subTest(options=list(options)):
                status, _, raw, _, channel_factory, launch = self.run_probe(options)
                self.assertEqual(status, 2)
                launch.assert_not_called()
                channel_factory.assert_not_called()
                self.assertNotIn("private", raw)

    def test_strict_host_id_validation_stops_before_command_channel(self):
        for host in (b"", b"GG1122334455", b"00112233445500"):
            with self.subTest(host=host):
                response = b"HTTP/1.1 200 Ok\nhost-id:" + host + b"\nsystem-version:14000039\n"
                status, _, raw, _, channel_factory, _ = self.run_probe(discovery=response)
                self.assertEqual(status, 2)
                channel_factory.assert_not_called()
                self.assertNotIn("GG1122334455", raw)

    def test_paired_identity_is_used_without_logging_or_modifying_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "private-prefix.bin"
            prefix = bytes(range(32))
            path.write_bytes(prefix)
            options = {k: v for k, v in self.options().items() if k != "accountId"}
            options["approvalPrefixPath"] = str(path)
            status, events, raw, channel, _, _ = self.run_probe(options)
            self.assertEqual(status, 1)
            self.assertEqual(channel.request.call_args.args[1][:32], prefix)
            self.assertEqual(path.read_bytes(), prefix)
            self.assertNotIn(str(path), raw)
            self.assertNotIn(prefix.hex(), raw)
            self.assertEqual(events[0]["identity_source"], "paired-prefix")

    def test_prior_metadata_is_read_only_and_missing_profile_is_not_created(self):
        with tempfile.TemporaryDirectory() as folder:
            profile = Path(folder) / "private-profile"
            profile.mkdir()
            db_path = profile / "metadata.db"
            with closing(sqlite3.connect(db_path)) as db:
                db.execute("CREATE TABLE user_info_tbl (uuid TEXT, target_owner INTEGER, online_user INTEGER)")
                db.execute("INSERT INTO user_info_tbl VALUES ('0102030405060708', 1, 1)")
                db.commit()
            before = hashlib.sha256(db_path.read_bytes()).digest()
            options = {k: v for k, v in self.options().items() if k != "accountId"}
            options["output"] = str(profile)
            original_connect = sqlite3.connect
            with patch.object(dt_diagnose.sqlite3, "connect", wraps=original_connect) as connect:
                status, events, raw, channel, _, _ = self.run_probe(options)
            self.assertEqual(status, 1)
            self.assertTrue(connect.call_args.kwargs["uri"])
            self.assertTrue(connect.call_args.args[0].endswith("?mode=ro"))
            self.assertEqual(hashlib.sha256(db_path.read_bytes()).digest(), before)
            self.assertEqual(list(profile.iterdir()), [db_path])
            self.assertEqual(channel.request.call_args.args[1][:32], power_request_prefix(ACCOUNT_ID))
            self.assertEqual(events[0]["identity_source"], "prior-metadata")
            self.assertNotIn(str(profile), raw)
            options["output"] = str(profile / "does-not-exist")
            status, _, _, _, factory, launch = self.run_probe(options)
            self.assertEqual(status, 2)
            self.assertFalse((profile / "does-not-exist").exists())
            factory.assert_not_called()
            launch.assert_not_called()

    def test_main_accepts_only_stdin_json_and_propagates_status(self):
        options = self.options()
        with patch.object(sys, "argv", ["dt_diagnose", "-"]), \
             patch.object(sys, "stdin", io.StringIO(json.dumps(options) + "\n")), \
             patch.object(dt_diagnose, "diagnose", return_value=1) as diagnose:
            self.assertEqual(dt_diagnose.main(), 1)
        diagnose.assert_called_once_with(options)
        for argv, stdin in ((["dt_diagnose", json.dumps(options)], ""),
                            (["dt_diagnose", "-"], "not JSON private-token")):
            output = io.StringIO()
            with patch.object(sys, "argv", argv), patch.object(sys, "stdin", io.StringIO(stdin)), \
                 patch.object(dt_diagnose, "diagnose") as diagnose, redirect_stdout(output):
                self.assertEqual(dt_diagnose.main(), 2)
            diagnose.assert_not_called()
            self.assertNotIn("private-token", output.getvalue())
            self.assertNotIn(ACCOUNT_ID, output.getvalue())


if __name__ == "__main__":
    unittest.main()
