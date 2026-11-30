"""Allowlisted, nonidentity fields for shareable Data Transfer diagnostics."""

import struct


def power_request_summary(body):
    """Describe an 88-byte 0x91 body without account or console identifiers.

    Unverified template words use their offsets as names. The account prefix,
    host ID, NP environment and padding are deliberately never returned.
    """
    if len(body) != 88:
        raise ValueError("expected an 88-byte Data Transfer power request")
    return {
        "body_size": len(body),
        "word_38": struct.unpack_from("<H", body, 38)[0],
        "word_40": struct.unpack_from("<I", body, 40)[0],
        "hardware": struct.unpack_from("<I", body, 44)[0],
        "product_code": struct.unpack_from("<I", body, 48)[0],
        "word_52": struct.unpack_from("<I", body, 52)[0],
        "firmware_a": struct.unpack_from("<I", body, 76)[0],
        "word_80": struct.unpack_from("<I", body, 80)[0],
        "firmware_b": struct.unpack_from("<I", body, 84)[0],
    }
