import io
import json
import socket
import struct
import unittest
from contextlib import redirect_stdout
from unittest.mock import MagicMock, patch

from cryptography.exceptions import InvalidTag

from poc.dt_diagnostics import power_request_summary
from poc.dt_download import DtChannel, LAUNCH4, SRCH, launch_console
from poc.dt_psk_client import recv_exact, recv_record, send_record


class DiagnosticSummaryTests(unittest.TestCase):
    def test_power_summary_only_contains_numeric_allowlisted_words(self):
        body = bytearray(88)
        body[:32] = b"ACCOUNT-DIGEST-SECRET".ljust(32, b"!")
        body[32:38] = b"HOSTID"
        body[56:73] = b"NP-ENV-SECRET".ljust(17, b"!")
        struct.pack_into("<H", body, 38, 7)
        for offset, value in ((40, 0x12c), (44, 3), (48, 0x282), (52, 1),
                              (76, 0x14000039), (80, 1), (84, 0x14000039)):
            struct.pack_into("<I", body, offset, value)
        self.assertEqual(power_request_summary(body), {
            "body_size": 88, "word_38": 7, "word_40": 0x12c, "hardware": 3,
            "product_code": 0x282, "word_52": 1, "firmware_a": 0x14000039,
            "word_80": 1, "firmware_b": 0x14000039,
        })

    def test_summary_rejects_truncated_or_extended_bodies(self):
        for size in (0, 87, 89):
            with self.subTest(size=size), self.assertRaises(ValueError):
                power_request_summary(bytes(size))


class DiscoveryDiagnosticTests(unittest.TestCase):
    SEARCH = (b"HTTP/1.1 200 Ok\n"
              b"host-id:DEADBEEF1234\nhost-name:SECRET-CONSOLE\n"
              b"system-version:14000039\nhost-address:SECRET-ADDRESS\n")

    def run_discovery(self, packets, **kwargs):
        events = []
        mock_socket = MagicMock()
        mock_socket.__enter__.return_value = mock_socket
        mock_socket.recvfrom.side_effect = packets
        output = io.StringIO()
        with patch("poc.dt_download.socket.socket", return_value=mock_socket), redirect_stdout(output):
            result = launch_console("SECRET-HOST", diagnostics=lambda event, **fields: events.append(
                {"event": event, **fields}), **kwargs)
        self.assertEqual(output.getvalue(), "")
        self.assertNotIn("SECRET", json.dumps(events))
        self.assertNotIn("DEADBEEF", json.dumps(events))
        return result, events, mock_socket

    def test_diagnostics_suppress_raw_discovery_but_preserve_wire_messages(self):
        launch = b"HTTP/1.1 620 Busy\nhost-address:SECRET-ADDRESS\n"
        result, events, sock = self.run_discovery([
            (self.SEARCH, ("SECRET-PEER", 1006)), (launch, ("SECRET-PEER", 1006)),
        ])
        self.assertEqual(result, self.SEARCH + launch)
        self.assertEqual(events, [
            {"event": "discovery_response", "stage": "search", "status": 200},
            {"event": "discovery_response", "stage": "launch", "status": 620},
        ])
        self.assertEqual(sock.sendto.call_args_list[0].args, (SRCH, ("SECRET-HOST", 1006)))
        self.assertEqual(sock.sendto.call_args_list[1].args, (LAUNCH4, ("SECRET-HOST", 1006)))

    def test_diagnostic_errors_never_include_discovery_payload(self):
        for packets in (
            [(b"BAD SECRET-PAYLOAD", ("SECRET-PEER", 1006))],
            [(self.SEARCH, ("SECRET-PEER", 1006)),
             (b"HTTP/1.1 500 SECRET-PAYLOAD", ("SECRET-PEER", 1006))],
        ):
            with self.subTest(packets=len(packets)):
                with self.assertRaises(ValueError) as error:
                    self.run_discovery(packets)
                self.assertNotIn("SECRET", str(error.exception))

    def test_launch_timeout_and_skip_are_explicit_without_payloads(self):
        result, events, _ = self.run_discovery([
            (self.SEARCH, ("SECRET-PEER", 1006)), socket.timeout("SECRET-TIMEOUT"),
        ])
        self.assertEqual(result, self.SEARCH)
        self.assertEqual(events[-1], {"event": "discovery_timeout", "stage": "launch"})
        _, events, sock = self.run_discovery([
            (self.SEARCH, ("SECRET-PEER", 1006)),
        ], skip_launch=True)
        self.assertEqual(events[-1], {"event": "discovery_launch_skipped"})
        self.assertEqual(sock.sendto.call_count, 1)


class EncryptedTransportDiagnosticTests(unittest.TestCase):
    SEND_KEY = b"SEND-KEY-SECRET!"
    RECV_KEY = b"RECV-KEY-SECRET!"
    SEND_NONCE = b"SNON"
    RECV_NONCE = b"RNON"

    def setUp(self):
        self.client, self.peer = socket.socketpair()
        self.client.settimeout(2)
        self.peer.settimeout(2)
        self.addCleanup(self.client.close)
        self.addCleanup(self.peer.close)
        self.events = []
        self.peer.sendall(b"SERVER-SECRET!!!" + bytes(48))
        with patch("poc.dt_download.socket.create_connection", return_value=self.client), \
             patch("poc.dt_download.os.urandom", return_value=b"CLIENT-SECRET!!!"), \
             patch("poc.dt_download.derive_with_oracle", return_value=(
                 self.SEND_KEY, self.RECV_KEY, self.SEND_NONCE, self.RECV_NONCE)):
            self.channel = DtChannel("SECRET-CONSOLE", 1004, "SECRET-ORACLE", 9022, version=0x140,
                                     diagnostics=self.collect)
        self.assertEqual(recv_exact(self.peer, 64), b"CLIENT-SECRET!!!" + bytes(48))
        self.assertEqual(recv_record(self.peer, self.SEND_KEY, self.SEND_NONCE, 0), b"")

    def collect(self, event, **fields):
        self.events.append({"event": event, **fields})

    def send_response(self, header, body=None, sequence=0):
        send_record(self.peer, self.RECV_KEY, self.RECV_NONCE, sequence, header)
        if body is not None:
            send_record(self.peer, self.RECV_KEY, self.RECV_NONCE, sequence + 1, body)

    def test_authenticated_result_and_header_version_are_logged_without_secrets(self):
        sub = self.channel.request(0x91, b"ACCOUNT-PREFIX-SECRET")
        self.assertEqual(recv_record(self.peer, self.SEND_KEY, self.SEND_NONCE, 1),
                         struct.pack("<BBHIQ", 0x91, sub, 0x140, 0, 21))
        self.assertEqual(recv_record(self.peer, self.SEND_KEY, self.SEND_NONCE, 2),
                         b"ACCOUNT-PREFIX-SECRET")
        self.send_response(struct.pack("<BBHIQ", 0x91, sub, 0x141, 6, 6), b"SECRET")
        self.assertEqual(self.channel.response(0x91, sub, max_body_size=4096), (6, b"SECRET"))
        event = self.events[-1]
        self.assertEqual({key: value for key, value in event.items() if key != "elapsed_ms"}, {
            "event": "response_header", "cmd": 0x91, "sub": 1, "version": 0x141,
            "result": 6, "size": 6,
        })
        self.assertGreaterEqual(event["elapsed_ms"], 0)
        self.assertNotIn("SECRET", json.dumps(self.events))
        self.assertEqual([event["event"] for event in self.events[:3]],
                         ["tcp_connected", "key_derivation_complete", "handshake_complete"])

    def test_tampered_aes_gcm_header_is_not_reported_as_authenticated_response(self):
        wire = MagicMock()
        send_record(wire, self.RECV_KEY, self.RECV_NONCE, 0,
                    struct.pack("<BBHIQ", 0x91, 1, 0x140, 6, 0))
        frame = bytearray(wire.sendall.call_args.args[0])
        frame[-1] ^= 1
        self.peer.sendall(frame)
        with self.assertRaises(InvalidTag):
            self.channel.response(0x91, 1)
        self.assertFalse(any(event["event"] == "response_header" for event in self.events))

    def test_command_and_subcommand_mismatches_are_rejected(self):
        for sequence, (cmd, sub) in enumerate(((0x92, 1), (0x91, 2))):
            self.send_response(struct.pack("<BBHIQ", cmd, sub, 0x140, 6, 0), sequence=sequence)
            with self.subTest(cmd=cmd, sub=sub), self.assertRaisesRegex(ValueError, "response mismatch"):
                self.channel.response(0x91, 1)

    def test_oversize_body_is_rejected_without_waiting_for_body_record(self):
        self.send_response(struct.pack("<BBHIQ", 0x91, 1, 0x140, 6, 4097))
        with self.assertRaisesRegex(ValueError, "diagnostic limit"):
            self.channel.response(0x91, 1, max_body_size=4096)
        self.assertEqual(self.channel.recv_sequence, 1)

    def test_truncated_encrypted_record_raises_eof(self):
        self.peer.sendall(bytes(12))
        self.peer.shutdown(socket.SHUT_WR)
        with self.assertRaises(EOFError):
            self.channel.response(0x91, 1)
        self.assertFalse(any(event["event"] == "response_header" for event in self.events))

    def test_authenticated_bad_header_length_is_rejected(self):
        self.send_response(b"SECRET")
        with self.assertRaisesRegex(ValueError, "unexpected response record"):
            self.channel.response(0x91, 1)
        self.assertNotIn("SECRET", json.dumps(self.events))

    def test_empty_authenticated_body_record_fails_without_retry_loop(self):
        self.send_response(struct.pack("<BBHIQ", 0x91, 1, 0x140, 6, 1), b"")
        with self.assertRaisesRegex(ValueError, "empty response body record"):
            self.channel.response(0x91, 1)
        self.assertEqual(self.channel.recv_sequence, 2)


class HandshakeCleanupTests(unittest.TestCase):
    def test_derivation_failure_closes_socket_even_before_assignment(self):
        sock = MagicMock()
        events = []
        with patch("poc.dt_download.socket.create_connection", return_value=sock), \
             patch("poc.dt_download.recv_exact", return_value=bytes(64)), \
             patch("poc.dt_download.derive_with_oracle", side_effect=RuntimeError("SECRET-ERROR")):
            with self.assertRaises(RuntimeError):
                DtChannel("SECRET-HOST", 1004, "SECRET-ORACLE", 9022,
                          diagnostics=lambda event, **fields: events.append({"event": event, **fields}))
        sock.close.assert_called_once()
        self.assertNotIn("SECRET", json.dumps(events))


if __name__ == "__main__":
    unittest.main()
