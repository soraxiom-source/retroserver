"""Build an original GB or GBC smoke ROM; the core supplies its own boot."""
from pathlib import Path
import sys


def fixture(color):
    rom = bytearray(32768)
    rom[0x100:0x104] = bytes([0x00, 0xC3, 0x50, 0x01])  # nop; jp $0150
    title = b"RETRO GBC" if color else b"RETRO GB"
    rom[0x134:0x134 + len(title)] = title
    rom[0x143] = 0xC0 if color else 0
    rom[0x14D] = (-sum(rom[0x134:0x14D]) - 25) & 255
    program = bytes([0xF3, 0x3E, 0xE4, 0xE0, 0x47, 0x18, 0xFE])  # di; set palette; loop
    rom[0x150:0x150 + len(program)] = program
    check = sum(rom) & 65535
    rom[0x14E:0x150] = check.to_bytes(2, "big")
    return rom


if __name__ == "__main__":
    target = Path(sys.argv[1])
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as destination:
        destination.write(fixture(target.suffix.lower() == ".gbc"))
