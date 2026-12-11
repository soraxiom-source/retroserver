"""Build an original ARM-mode GBA SRAM exerciser.

Press A once to increase the first SRAM byte and toggle the screen between red
and green. A green screen after reopening verifies cartridge RAM was restored.
The ROM uses mGBA's HLE BIOS and contains no code or assets from a commercial ROM.
"""
from pathlib import Path
import struct
import sys


def fixture():
    rom = bytearray(32768)
    rom[0xA0:0xAC] = b"RETRO SRAM  "
    rom[0xAC:0xB0] = b"ZZRS"
    rom[0xB0:0xB2] = b"00"
    rom[0xB2] = 0x96
    rom[0xBD] = (-sum(rom[0xA0:0xBD]) - 0x19) & 255
    struct.pack_into("<I", rom, 0, 0xEA00002E)  # b 0xC0

    code = []
    labels = {}
    branches = []

    def emit(*words):
        code.extend(words)

    def label(name):
        labels[name] = len(code)

    def branch(name, op=0xEA000000):
        branches.append((len(code), name, op))
        emit(0)

    # Constants at the end of .text. PC-relative LDR has an eight-byte bias.
    constants = []
    def ldr(register, value):
        constants.append((len(code), register, value))
        emit(0)

    ldr(0, 0x04000000)  # display control
    ldr(1, 0x0403)      # mode 3, BG2
    emit(0xE1C010B0)   # strh r1,[r0]
    ldr(0, 0x0E000000)  # SRAM
    ldr(2, 0x04000130)  # KEYINPUT
    emit(0xE5D03000, 0xE35300FF, 0x03A03000)  # ldrb r3,[r0]; cmp #255; moveq #0

    label("draw")
    ldr(4, 0x06000000)  # VRAM
    ldr(5, 0x06012C00)  # end of 240*160*2 byte framebuffer
    ldr(6, 0x03E0)      # green
    emit(0xE3130001, 0x03A0601F)  # tst r3,#1; moveq r6,#31 (red)
    label("fill")
    emit(0xE0C460B2, 0xE1540005)  # strh r6,[r4],#2; cmp r4,r5
    branch("fill", 0x1A000000)

    label("press")
    emit(0xE1D210B0, 0xE3110001)  # ldrh r1,[r2]; tst r1,#1
    branch("press", 0x1A000000)
    emit(0xE2833001, 0xE5C03000)  # add r3,r3,#1; strb r3,[r0]
    label("release")
    emit(0xE1D210B0, 0xE3110001)
    branch("release", 0x0A000000)
    branch("draw")

    for index, destination, op in branches:
        code[index] = op | ((labels[destination] - index - 2) & 0xFFFFFF)
    for index, register, value in constants:
        offset = (len(code) - index - 2) * 4
        code[index] = 0xE59F0000 | register << 12 | offset
        emit(value)
    struct.pack_into("<" + "I" * len(code), rom, 0xC0, *code)
    rom[0x300:0x309] = b"SRAM_V113"
    return rom


if __name__ == "__main__":
    target = Path(sys.argv[1])
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as destination:
        destination.write(fixture())
