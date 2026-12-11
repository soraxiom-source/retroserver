import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.library import Library
from backend.storage import Conflict, LeaseReplaced, Store
from tests.make_gba_fixture import fixture


class SaveTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.store = Store(self.root, generations=2)
        self.game = "a" * 64
        self.token = self.store.acquire(self.game, None)

    def test_revision_backups_and_restart(self):
        one = self.store.write(self.game, self.token, "0", b"one", b"clock")
        two = self.store.write(self.game, self.token, one["revision"], b"two", None)
        self.assertEqual(self.store.write(self.game, self.token, one["revision"], b"two", None), two)
        with self.assertRaises(Conflict):
            self.store.write(self.game, self.token, one["revision"], b"stale", None)
        self.assertEqual(Store(self.root).current(self.game), two)
        self.assertEqual((self.root / "backups" / self.game / "save" / one["revision"] / "game.rtc").read_bytes(), b"clock")

    def test_failed_pointer_keeps_previous_generation(self):
        from backend.storage import atomic
        one = self.store.write(self.game, self.token, "0", b"one", None)

        def fail(path, content):
            if path.name == "current.json":
                raise OSError("simulated failure")
            atomic(path, content)

        with patch("backend.storage.atomic", side_effect=fail), self.assertRaises(OSError):
            self.store.write(self.game, self.token, one["revision"], b"two", None)
        self.assertEqual(Store(self.root).current(self.game), one)

    def test_lease_and_states(self):
        with self.assertRaises(Conflict):
            self.store.acquire(self.game, None)
        one = self.store.write_state(self.game, self.token, 1, "mgba", "4.2.3", b"state")
        self.assertEqual(self.store.state(self.game, 1), (one, b"state"))
        self.store.release(self.game, self.token)
        another = self.store.acquire(self.game, None)
        with self.assertRaises(Conflict):
            self.store.write_state(self.game, self.token, 1, "mgba", "4.2.3", b"stale")
        self.store.write_state(self.game, another, 1, "mgba", "4.2.3", b"next")
        self.assertEqual(len(list((self.root / "backups" / self.game / "state-1").glob("*.state"))), 1)

    def test_takeover_revokes_old_tab_without_replacing_its_save(self):
        first = self.store.write(self.game, self.token, "0", b"one", None)
        replacement = self.store.acquire(self.game, None, takeover=True)
        self.assertNotEqual(replacement, self.token)
        self.assertEqual(self.store.current(self.game), first)
        self.store.release(self.game, self.token)
        with self.assertRaises(LeaseReplaced):
            self.store.write(self.game, self.token, first["revision"], b"old tab", None)
        self.store.require(self.game, replacement)
        self.store.release(self.game, replacement)
        with self.assertRaises(LeaseReplaced):
            self.store.acquire(self.game, self.token)

    def test_add_rom_never_overwrites_and_deduplicates(self):
        library = Library(self.root)
        first = fixture()
        second = bytearray(first)
        second[-1] = 1
        added = library.add("テスト.gba", first)
        duplicate = library.add("別名.gba", first)
        collision = library.add("テスト.gba", second)
        self.assertTrue(added["added"])
        self.assertFalse(duplicate["added"])
        self.assertEqual(added["game"], duplicate["game"])
        self.assertTrue(collision["added"])
        self.assertNotEqual(added["game"]["filename"], collision["game"]["filename"])
        self.assertEqual((self.root / "gba" / "テスト.gba").read_bytes(), first)
        self.assertEqual(len(library.scan()), 2)

    def test_add_rom_rejects_bad_header_and_path(self):
        library = Library(self.root)
        with self.assertRaises(ValueError):
            library.add("../outside.gba", fixture())
        with self.assertRaises(ValueError):
            library.add("broken.gba", bytes(32768))
        self.assertEqual(library.scan(), [])

    def test_scan_headers_duplicates_and_symlinks(self):
        first = self.root / "fixture.GBA"
        first.write_bytes(fixture())
        (self.root / "duplicate.gba").write_bytes(first.read_bytes())
        outside = self.root / "outside.txt"
        outside.write_bytes(b"\0" * 512)
        (self.root / "link.gba").symlink_to(outside)
        color = bytearray(512)
        color[0x134:0x138] = b"TEST"
        color[0x143] = 0x80
        (self.root / "color.gb").write_bytes(color)
        games = Library(self.root).scan()
        self.assertEqual([(game["title"], game["system"]) for game in games],
                         [("RETRO SRAM", "gba"), ("TEST", "gbc")])


if __name__ == "__main__":
    unittest.main()
