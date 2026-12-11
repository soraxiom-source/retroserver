from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class System:
    extension: str
    core: str
    label: str
    width: int
    height: int

    def header(self, data: bytes):
        if self.extension == "gba":
            return text(data[0xA0:0xAC]), text(data[0xAC:0xB0])
        end = 0x13F if data[0x143] & 0x80 else 0x144
        return text(data[0x134:end]), text(data[0x13F:0x143]) if end == 0x13F else ""


def text(data):
    return "".join(chr(byte) if 32 <= byte < 127 else " " for byte in data.split(b"\0")[0]).strip()


SYSTEMS = {system.extension: system for system in (
    System("gba", "mgba", "GBA", 240, 160),
    System("gbc", "gambatte", "GBC", 160, 144),
    System("gb", "gambatte", "GB", 160, 144),
)}


def system_for(path: Path, header):
    system = SYSTEMS.get(path.suffix.lower().lstrip("."))
    if not system or len(header) < (0xC0 if system.extension == "gba" else 0x150):
        return None
    if system.extension == "gb" and header[0x143] in (0x80, 0xC0):
        return SYSTEMS["gbc"]
    return system
