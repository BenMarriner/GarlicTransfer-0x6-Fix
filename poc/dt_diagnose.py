#!/usr/bin/env python3
"""Inspect the initial 0x91 response without starting a save transfer.

Run ``python -m poc.dt_diagnose -`` with one JSON options object on stdin.
The probe uses the normal request builder, sends exactly one 0x91 request,
and closes the command socket after its initial response. In particular, it
does not wait for a power-button press, open port 1005, or send DisconnectPS5.
"""

import json
import re
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

from poc.dt_backend import (
    LEGACY_BODY_HOST_ID,
    build_power_request_body,
    channel_host,
    discovery_host_id,
    hardware_id,
    power_request_prefix,
)
from poc.dt_diagnostics import power_request_summary
from poc.dt_download import DtChannel, discovery_versions, launch_console
from poc.dt_layout import metadata_file


ALLOWED_OPTIONS = frozenset({
    "clientHost", "oracleHost", "oraclePort", "interface", "hardware",
    "preferIpv6", "accountId", "approvalPrefixPath", "output",
    "consoleState", "menuState",
})
CONSOLE_STATES = frozenset({"home", "other", "unknown"})
MENU_STATES = frozenset({"update-required", "other", "unknown"})
MAX_RESPONSE_BODY = 4096
MAX_OPTIONS_LENGTH = 65536


def emit_diagnostic(event, **fields):
    """Emit only summaries supplied by the diagnostic transport/helpers."""
    print(json.dumps({"type": "diagnostic", "event": event, **fields}), flush=True)


def _validate_options(options):
    if not isinstance(options, dict) or options.keys() - ALLOWED_OPTIONS:
        raise ValueError("invalid diagnostic options")
    for key in ("clientHost", "oracleHost"):
        if not isinstance(options.get(key), str) or not options[key].strip():
            raise ValueError("missing endpoint")
    port = options.get("oraclePort", 9022)
    if isinstance(port, bool) or not str(port).isdigit() or not 1 <= int(port) <= 65535:
        raise ValueError("invalid oracle port")
    hardware = options.get("hardware", 0)
    if isinstance(hardware, bool) or str(hardware) not in {"0", "1", "2", "3"}:
        raise ValueError("invalid hardware ID")
    if not isinstance(options.get("preferIpv6", False), bool):
        raise ValueError("invalid address-family preference")
    if not isinstance(options.get("interface", ""), (str, int)):
        raise ValueError("invalid interface")
    if options.get("consoleState", "unknown") not in CONSOLE_STATES:
        raise ValueError("invalid console-state observation")
    if options.get("menuState", "unknown") not in MENU_STATES:
        raise ValueError("invalid menu-state observation")
    account = options.get("accountId")
    if account is not None and (not isinstance(account, str) or not re.fullmatch(r"[0-9]+", account)):
        raise ValueError("account ID must be a decimal string")
    for key in ("approvalPrefixPath", "output"):
        if key in options and (not isinstance(options[key], str) or not options[key]):
            raise ValueError("invalid identity path")
    if account is not None and options.get("approvalPrefixPath"):
        raise ValueError("choose one explicit identity source")


def _identity(options):
    if options.get("accountId") is not None:
        return power_request_prefix(options["accountId"]), "account-id"
    if options.get("approvalPrefixPath"):
        return power_request_prefix(None, prefix_path=options["approvalPrefixPath"]), "paired-prefix"
    if options.get("output"):
        # Unlike normal browsing, a diagnostic must never create or modify a
        # profile. Read existing metadata through SQLite's read-only mode.
        path = metadata_file(Path(options["output"]).expanduser()).resolve()
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            rows = db.execute(
                "SELECT DISTINCT uuid FROM user_info_tbl "
                "WHERE target_owner = 1 AND online_user = 1"
            ).fetchall()
        if (len(rows) != 1 or not isinstance(rows[0][0], str)
                or not re.fullmatch(r"[0-9a-fA-F]{16}", rows[0][0])):
            raise ValueError("metadata identity is ambiguous")
        return power_request_prefix(str(int(rows[0][0], 16))), "prior-metadata"
    raise ValueError("an identity is required")


def _error_type(exc):
    # Exception messages can contain addresses, paths or remote bytes. Keep
    # this mapping fixed rather than serializing the exception or its repr.
    if isinstance(exc, TimeoutError):
        return "timeout"
    if isinstance(exc, EOFError):
        return "connection-closed"
    if isinstance(exc, ConnectionError):
        return "connection-error"
    if isinstance(exc, (ValueError, TypeError, KeyError)):
        return "invalid-input-or-response"
    if isinstance(exc, OSError):
        return "io-error"
    if isinstance(exc, sqlite3.Error):
        return "metadata-error"
    return "unexpected-error"


def diagnose(options):
    """Return 0 for accepted/pending, 1 for rejection, or 2 for local failure."""
    command = None
    phase = "options"
    status = 2
    try:
        _validate_options(options)
        prefix, identity_source = _identity(options)
        emit_diagnostic(
            "probe-start", console_state=options.get("consoleState", "unknown"),
            menu_state=options.get("menuState", "unknown"), identity_source=identity_source,
        )
        phase = "discovery"
        response = launch_console(options["clientHost"], diagnostics=emit_diagnostic)
        host_id = discovery_host_id(response)
        if not isinstance(host_id, str) or not re.fullmatch(r"[0-9a-fA-F]{12}", host_id):
            raise ValueError("missing or invalid console ID")
        protocol_version, firmware_version = discovery_versions(response)
        host = channel_host(
            options["clientHost"], options.get("interface", ""), response,
            options.get("preferIpv6", False),
        )
        hardware = hardware_id(options, response)
        body = build_power_request_body(firmware_version, hardware, host_id, prefix)
        hardware_source = (
            "explicit" if int(options.get("hardware", 0)) else
            "observed-host-map" if host_id in (LEGACY_BODY_HOST_ID, "5C96661F7C1A") else
            "default-guess"
        )
        emit_diagnostic(
            "power-request", protocol_version=protocol_version,
            hardware_source=hardware_source,
            transport_family="ipv6" if ":" in host else "ipv4",
            **power_request_summary(body),
        )
        phase = "channel"
        command = DtChannel(
            host, 1004, options["oracleHost"], int(options.get("oraclePort", 9022)),
            version=protocol_version, diagnostics=emit_diagnostic,
        )
        phase = "request"
        started = time.monotonic()
        sub = command.request(0x91, body)
        phase = "response"
        result, response_body = command.response(0x91, sub, max_body_size=MAX_RESPONSE_BODY)
        outcome = "accepted" if result == 0 else "waiting-for-power" if result == 33 else "rejected"
        emit_diagnostic(
            "probe-result", command=0x91, result=result, outcome=outcome,
            response_body_size=len(response_body),
            elapsed_ms=round((time.monotonic() - started) * 1000, 3),
            response_stage="initial",
        )
        status = 0 if result in (0, 33) else 1
    except Exception as exc:
        emit_diagnostic("probe-error", phase=phase, error_type=_error_type(exc))
    finally:
        if command is not None:
            try:
                command.close()
                emit_diagnostic("probe-closed")
            except Exception as exc:
                emit_diagnostic("probe-error", phase="close", error_type=_error_type(exc))
                status = 2
    return status


def main():
    if sys.argv[1:] != ["-"]:
        emit_diagnostic("probe-error", phase="options", error_type="stdin-json-required")
        return 2
    try:
        line = sys.stdin.readline(MAX_OPTIONS_LENGTH + 1)
        if len(line) > MAX_OPTIONS_LENGTH:
            raise ValueError("options too long")
        options = json.loads(line)
    except Exception as exc:
        emit_diagnostic("probe-error", phase="options", error_type=_error_type(exc))
        return 2
    return diagnose(options)


if __name__ == "__main__":
    raise SystemExit(main())
