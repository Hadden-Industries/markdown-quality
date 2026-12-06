# SPDX-License-Identifier: AGPL-3.0-only
"""Verify the host-independent structural admission of the Linux extractor."""

import json
import pathlib
import runpy
import struct
import sys
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
verify_static_elf = runpy.run_path(str(ROOT / 'scripts/build-rust-audit-info-linux.py'))['verify_static_elf']


class StaticElfTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = pathlib.Path(temporary.name) / 'fixture'
        self.elf = bytearray(160)
        self.elf[:6] = b'\x7fELF\x02\x01'
        struct.pack_into('<HH', self.elf, 16, 2, 62)
        struct.pack_into('<Q', self.elf, 32, 64)
        struct.pack_into('<HH', self.elf, 54, 56, 1)

    def verify(self):
        self.path.write_bytes(self.elf)
        verify_static_elf(self.path)

    def test_accepts_static_amd64_structure(self):
        self.verify()

    def test_rejects_a_different_machine(self):
        struct.pack_into('<H', self.elf, 18, 183)
        with self.assertRaisesRegex(ValueError, 'AMD64'):
            self.verify()

    def test_rejects_a_dynamic_interpreter(self):
        struct.pack_into('<I', self.elf, 64, 3)
        with self.assertRaisesRegex(ValueError, 'interpreter'):
            self.verify()

    def test_rejects_a_shared_library_dependency(self):
        struct.pack_into('<I', self.elf, 64, 2)
        struct.pack_into('<Q', self.elf, 72, 128)
        struct.pack_into('<Q', self.elf, 96, 16)
        struct.pack_into('<qQ', self.elf, 128, 1, 0)
        with self.assertRaisesRegex(ValueError, 'shared library'):
            self.verify()

    def test_platform_pins_keep_distinct_source_authorities(self):
        pins = json.loads((ROOT / 'scripts/snapper-rust-audit-info.json').read_bytes())['executables']
        self.assertEqual(pins['win32-x64']['buildEvidenceTool'], 'rustAuditInfo')
        self.assertEqual(pins['linux-x64']['target'], 'x86_64-unknown-linux-musl')
        self.assertRegex(pins['linux-x64']['sha256'], r'^[a-f0-9]{64}$')


if __name__ == '__main__':
    unittest.main()
