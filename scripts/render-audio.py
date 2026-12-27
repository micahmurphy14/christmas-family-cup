#!/usr/bin/env python3
"""Render studio Christmas beds and sound effects with FluidSynth."""

import math
import struct
import subprocess
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "audio"
WORK = Path("/tmp/cfc-audio")
SF2 = "/usr/share/sounds/sf2/FluidR3_GM.sf2"
PPQ = 480

NOTE = {
    "C2": 36, "D2": 38, "E2": 40, "F2": 41, "G2": 43, "A2": 45, "B2": 47,
    "C3": 48, "D3": 50, "E3": 52, "F3": 53, "G3": 55, "A3": 57, "B3": 59,
    "C4": 60, "D4": 62, "E4": 64, "F4": 65, "G4": 67, "A4": 69, "B4": 71,
    "C5": 72, "D5": 74, "E5": 76, "F5": 77, "G5": 79, "A5": 81, "B5": 83,
    "C6": 84, "D6": 86, "E6": 88, "G6": 91, "A6": 93,
}


def vlq(value):
    parts = [value & 0x7F]
    value >>= 7
    while value:
        parts.append(0x80 | (value & 0x7F))
        value >>= 7
    return bytes(reversed(parts))


class Track:
    def __init__(self):
        self.events = []

    def add(self, tick, payload):
        self.events.append((tick, payload))

    def program(self, tick, channel, program):
        self.add(tick, bytes([0xC0 | channel, program]))

    def note(self, tick, channel, pitch, duration, velocity):
        velocity = max(1, min(127, int(velocity)))
        self.add(tick, bytes([0x90 | channel, pitch, velocity]))
        self.add(tick + max(1, duration), bytes([0x80 | channel, pitch, 0]))

    def dump(self):
        self.events.sort(key=lambda item: item[0])
        data = bytearray()
        cursor = 0
        for tick, payload in self.events:
            data.extend(vlq(max(0, tick - cursor)))
            data.extend(payload)
            cursor = tick
        data.extend(vlq(0))
        data.extend(b"\xFF\x2F\x00")
        return b"MTrk" + struct.pack(">I", len(data)) + data


def write_midi(path, tracks, tempo_bpm):
    header = b"MThd" + struct.pack(">IHHH", 6, 1, len(tracks) + 1, PPQ)
    tempo = Track()
    mpqn = int(60_000_000 / tempo_bpm)
    tempo.add(0, b"\xFF\x51\x03" + struct.pack(">I", mpqn)[1:])
    body = header + tempo.dump() + b"".join(track.dump() for track in tracks)
    path.write_bytes(body)


def beats(value):
    return int(round(value * PPQ))


def add_chord(track, tick, channel, pitches, duration, velocity):
    for pitch in pitches:
        track.note(tick, channel, pitch, duration, velocity)


def render_midi(midi_path, wav_path):
    subprocess.check_call([
        "fluidsynth", "-ni", "-g", "0.72", "-r", "44100",
        "-F", str(wav_path), SF2, str(midi_path),
    ])


def wav_duration(path):
    probe = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(path),
    ], text=True).strip()
    return float(probe)


def last_sound_seconds(path, threshold=280):
    with wave.open(str(path), "rb") as handle:
        rate = handle.getframerate()
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        frames = handle.readframes(handle.getnframes())
    if width != 2:
        raise RuntimeError(f"expected 16-bit wav, got {path}")
    samples = struct.unpack("<" + "h" * (len(frames) // 2), frames)
    last = 0
    step = channels
    for index in range(0, len(samples), step):
        peak = max(abs(samples[index + offset]) for offset in range(channels))
        if peak >= threshold:
            last = index // channels
    return last / rate


def trim_wav(source, dest, end_seconds, fade_out=0.08):
    duration = max(0.2, end_seconds)
    fade_start = max(0.0, duration - fade_out)
    subprocess.check_call([
        "ffmpeg", "-y", "-i", str(source),
        "-af", f"atrim=0:{duration:.3f},asetpts=PTS-STARTPTS,afade=t=out:st={fade_start:.3f}:d={fade_out:.3f}",
        str(dest),
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def seamless_loop(source, dest, fade=1.6):
    duration = wav_duration(source)
    fade = min(fade, max(0.4, duration / 8))
    subprocess.check_call([
        "ffmpeg", "-y", "-i", str(source),
        "-filter_complex",
        f"[0]atrim=0:{duration - fade:.3f},asetpts=PTS-STARTPTS[main];"
        f"[0]atrim={duration - fade:.3f}:{duration:.3f},asetpts=PTS-STARTPTS[tail];"
        f"[0]atrim=0:{fade:.3f},asetpts=PTS-STARTPTS[head];"
        f"[tail][head]acrossfade=d={fade:.3f}:c1=tri:c2=tri[xf];"
        f"[main][xf]concat=n=2:v=0:a=1[out]",
        "-map", "[out]", str(dest),
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def master(wav_path, mp3_path, kind):
    if kind == "sfx":
        filters = [
            "highpass=f=80",
            "lowpass=f=12000",
            "equalizer=f=220:t=q:w=0.9:g=1.4",
            "equalizer=f=2800:t=q:w=1.0:g=1.6",
            "extrastereo=m=1.15",
            "aecho=0.7:0.55:28:0.12",
            "loudnorm=I=-16:TP=-1.5:LRA=8",
        ]
    else:
        filters = [
            "highpass=f=40",
            "lowpass=f=14000",
            "equalizer=f=160:t=q:w=0.8:g=2.4",
            "equalizer=f=900:t=q:w=1.0:g=0.6",
            "equalizer=f=3400:t=q:w=1.1:g=1.5",
            "acompressor=threshold=-18dB:ratio=2.2:attack=18:release=160:makeup=1.4",
            "extrastereo=m=1.32",
            "aecho=0.82:0.72:42|78:0.16|0.10",
            "loudnorm=I=-16:TP=-1.5:LRA=11",
        ]
    subprocess.check_call([
        "ffmpeg", "-y", "-i", str(wav_path),
        "-af", ",".join(filters),
        "-codec:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", "-ac", "2",
        str(mp3_path),
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


LOBBY_CHORDS = [
    (["C3", "E3", "G3", "B3"], "C2", "G2"),
    (["A2", "C3", "E3", "G3"], "A2", "E3"),
    (["F2", "A2", "C3", "E3"], "F2", "C3"),
    (["G2", "B2", "D3", "F3"], "G2", "D3"),
]


def lobby_tracks():
    piano, strings, bass, celesta, bells, drums = (Track() for _ in range(6))
    piano.program(0, 0, 0)
    strings.program(0, 1, 48)
    bass.program(0, 2, 32)
    celesta.program(0, 3, 8)
    bells.program(0, 4, 9)
    drums.program(0, 9, 40)

    silent = [
        ("G4", 1), ("A4", 0.5), ("G4", 1), ("E4", 2),
        ("G4", 1), ("A4", 0.5), ("G4", 1), ("E4", 2),
        ("D5", 1.5), ("D5", 0.5), ("B4", 2),
        ("C5", 1.5), ("C5", 0.5), ("G4", 2),
        ("A4", 1.5), ("A4", 0.5), ("C5", 1), ("B4", 0.5), ("A4", 1),
        ("G4", 1), ("A4", 0.5), ("G4", 1), ("E4", 2),
        ("A4", 1.5), ("A4", 0.5), ("C5", 1), ("B4", 0.5), ("A4", 1),
        ("D5", 1.5), ("D5", 0.5), ("F5", 1), ("E5", 0.5), ("D5", 1),
        ("C5", 2), ("G4", 2),
    ]
    merry = [
        ("G4", 1), ("C5", 1), ("C5", 0.5), ("D5", 0.5), ("C5", 0.5), ("B4", 0.5),
        ("A4", 1), ("A4", 1), ("A4", 1), ("D5", 1), ("D5", 0.5), ("E5", 0.5),
        ("D5", 0.5), ("C5", 0.5), ("B4", 1), ("G4", 1),
        ("G4", 1), ("E5", 1), ("E5", 0.5), ("F5", 0.5), ("E5", 0.5), ("D5", 0.5),
        ("C5", 1), ("A4", 1), ("G4", 0.5), ("G4", 0.5), ("A4", 1), ("D5", 1),
        ("B4", 1), ("C5", 2),
    ]
    deck = [
        ("G4", 1.5), ("F4", 0.5), ("E4", 1), ("D4", 1), ("C4", 1), ("D4", 1), ("E4", 1), ("C4", 1),
        ("D4", 0.5), ("E4", 0.5), ("F4", 0.5), ("D4", 0.5), ("E4", 1.5), ("D4", 0.5), ("C4", 1), ("B3", 1), ("C4", 2),
        ("G4", 1.5), ("F4", 0.5), ("E4", 1), ("D4", 1), ("C4", 1), ("D4", 1), ("E4", 1), ("C4", 1),
        ("A4", 1), ("A4", 1), ("A4", 1.5), ("G4", 0.5), ("F4", 1), ("E4", 1), ("D4", 2),
        ("G4", 1.5), ("F4", 0.5), ("E4", 1), ("D4", 1), ("C4", 1), ("D4", 1), ("E4", 1), ("C4", 1),
        ("D4", 0.5), ("E4", 0.5), ("F4", 0.5), ("D4", 0.5), ("E4", 1.5), ("D4", 0.5), ("C4", 1), ("B3", 1), ("C4", 2),
    ]
    melody = silent + merry + deck
    tick = 0
    for index, (name, length) in enumerate(melody):
        velocity = 74 + (index % 6) * 5
        piano.note(tick, 0, NOTE[name], max(40, beats(length) - 18), velocity)
        if index % 3 == 0:
            celesta.note(tick, 3, NOTE[name] + 12, beats(0.45), 48 + (index % 4) * 4)
        tick += beats(length)

    bar = 0
    while beats(bar * 4) < tick:
        start = beats(bar * 4)
        chord, root, walk = LOBBY_CHORDS[bar % 4]
        add_chord(piano, start, 0, [NOTE[n] for n in chord], beats(3.5), 42 + (bar % 3) * 3)
        add_chord(strings, start, 1, [NOTE[n] + 12 for n in chord[:3]], beats(3.85), 38 + (bar % 2) * 4)
        bass.note(start, 2, NOTE[root], beats(1.7), 76)
        bass.note(start + beats(2), 2, NOTE[walk], beats(1.5), 66)
        drums.note(start, 9, 54, beats(0.18), 34)
        drums.note(start + beats(2), 9, 51, beats(0.2), 28)
        if bar % 2 == 1:
            bells.note(start + beats(1.5), 4, NOTE["E6"], beats(0.2), 36)
            bells.note(start + beats(1.7), 4, NOTE["G6"], beats(0.2), 32)
        bar += 1

    # Resolve onto the opening harmony so the loop can crossfade cleanly.
    add_chord(strings, max(0, tick - beats(4)), 1, [NOTE["C4"], NOTE["E4"], NOTE["G4"]], beats(4), 40)
    piano.note(max(0, tick - beats(2)), 0, NOTE["C4"], beats(2), 58)
    return [piano, strings, bass, celesta, bells, drums], 78, tick


def game_tracks():
    piano, strings, bass, celesta, brass, bells, drums = (Track() for _ in range(7))
    piano.program(0, 0, 0)
    strings.program(0, 1, 48)
    bass.program(0, 2, 32)
    celesta.program(0, 3, 10)
    brass.program(0, 4, 61)
    bells.program(0, 5, 9)
    drums.program(0, 9, 40)

    jingle = [
        ("E5", 1), ("E5", 1), ("E5", 2), ("E5", 1), ("E5", 1), ("E5", 2),
        ("E5", 1), ("G5", 1), ("C5", 1.5), ("D5", 0.5), ("E5", 4),
        ("F5", 1), ("F5", 1), ("F5", 1.5), ("F5", 0.5), ("F5", 1), ("E5", 1), ("E5", 1), ("E5", 0.5), ("E5", 0.5),
        ("E5", 1), ("D5", 1), ("D5", 1), ("E5", 1), ("D5", 2), ("G5", 2),
    ]
    joy = [
        ("C5", 1), ("B4", 0.75), ("A4", 0.25), ("G4", 1.5), ("F4", 0.5),
        ("E4", 1), ("D4", 1), ("C4", 1.5), ("G4", 0.5),
        ("A4", 1.5), ("A4", 0.5), ("B4", 1.5), ("B4", 0.5), ("C5", 2),
        ("C5", 1), ("B4", 0.75), ("A4", 0.25), ("G4", 1.5), ("F4", 0.5),
        ("E4", 1), ("D4", 1), ("C4", 1.5), ("G4", 0.5),
        ("A4", 1.5), ("A4", 0.5), ("B4", 1.5), ("B4", 0.5), ("C5", 2),
        ("C5", 1), ("C5", 1), ("B4", 1), ("A4", 1), ("G4", 2), ("C5", 2),
    ]
    melody = jingle + joy + jingle + joy + jingle
    tick = 0
    for index, (name, length) in enumerate(melody):
        piano.note(tick, 0, NOTE[name], max(28, beats(length) - 20), 84 + (index % 5) * 6)
        if index % 2 == 0:
            celesta.note(tick, 3, NOTE[name], beats(0.32), 46)
        tick += beats(length)

    progression = [
        ("C2", ["C3", "E3", "G3", "B3"]),
        ("G2", ["G2", "B2", "D3", "F3"]),
        ("A2", ["A2", "C3", "E3", "G3"]),
        ("F2", ["F2", "A2", "C3", "E3"]),
    ]
    bar = 0
    while beats(bar * 4) < tick:
        start = beats(bar * 4)
        root, chord = progression[bar % 4]
        add_chord(piano, start, 0, [NOTE[n] for n in chord], beats(1.5), 46)
        add_chord(piano, start + beats(2), 0, [NOTE[n] for n in chord], beats(1.4), 40)
        add_chord(strings, start, 1, [NOTE[n] + 12 for n in chord[:3]], beats(3.7), 42)
        if bar % 2 == 0:
            add_chord(brass, start, 4, [NOTE[chord[1]] + 12, NOTE[chord[2]] + 12], beats(0.7), 54)
        bass.note(start, 2, NOTE[root], beats(0.85), 88)
        bass.note(start + beats(1), 2, NOTE[root] + 7, beats(0.7), 74)
        bass.note(start + beats(2), 2, NOTE[root] + 4, beats(0.8), 80)
        bass.note(start + beats(3), 2, NOTE[root] + 7, beats(0.7), 72)
        drums.note(start, 9, 36, beats(0.18), 74)
        drums.note(start + beats(1), 9, 54, beats(0.12), 50)
        drums.note(start + beats(2), 9, 38, beats(0.16), 64)
        drums.note(start + beats(3), 9, 54, beats(0.12), 46)
        bells.note(start + beats(0.5), 5, NOTE["G6"], beats(0.12), 42)
        bells.note(start + beats(1.5), 5, NOTE["E6"], beats(0.12), 38)
        bells.note(start + beats(2.5), 5, NOTE["G6"], beats(0.12), 40)
        bells.note(start + beats(3.5), 5, NOTE["C6"], beats(0.12), 36)
        bar += 1
    return [piano, strings, bass, celesta, brass, bells, drums], 120, tick


def fanfare_tracks():
    piano, brass, bells, strings, drums = (Track() for _ in range(5))
    piano.program(0, 0, 0)
    brass.program(0, 1, 61)
    bells.program(0, 2, 14)
    strings.program(0, 3, 48)
    drums.program(0, 9, 48)
    phrase = [
        ("C5", 0.5), ("E5", 0.5), ("G5", 0.5), ("C6", 1.5),
        ("G5", 0.5), ("A5", 0.5), ("G5", 0.5), ("E5", 1),
        ("F5", 0.5), ("G5", 0.5), ("A5", 0.5), ("C6", 1.5),
        ("E6", 0.5), ("D6", 0.5), ("C6", 1),
        ("G5", 0.5), ("C6", 0.5), ("E6", 0.5), ("G6", 2),
        ("E6", 0.5), ("C6", 0.5), ("G5", 0.5), ("E5", 1),
        ("C5", 0.5), ("E5", 0.5), ("G5", 0.5), ("C6", 3),
    ]
    tick = 0
    for name, length in phrase:
        piano.note(tick, 0, NOTE[name], max(20, beats(length) - 8), 102)
        brass.note(tick, 1, NOTE[name] - 12, max(16, beats(length) - 6), 86)
        bells.note(tick, 2, NOTE[name], beats(min(length, 0.7)), 74)
        tick += beats(length)
    add_chord(strings, 0, 3, [NOTE["C4"], NOTE["E4"], NOTE["G4"], NOTE["B4"]], beats(8), 62)
    add_chord(brass, beats(8), 1, [NOTE["F4"], NOTE["A4"], NOTE["C5"]], beats(4), 72)
    add_chord(piano, beats(16), 0, [NOTE["C4"], NOTE["G4"], NOTE["C5"], NOTE["E5"]], beats(4), 84)
    add_chord(strings, beats(16), 3, [NOTE["C4"], NOTE["E4"], NOTE["G4"], NOTE["C5"]], beats(5), 70)
    drums.note(0, 9, 49, beats(0.5), 96)
    drums.note(beats(8), 9, 57, beats(0.4), 78)
    drums.note(beats(16), 9, 49, beats(0.6), 100)
    drums.note(beats(16), 9, 52, beats(0.4), 70)
    return [piano, brass, bells, strings, drums], 108, tick


def sfx_midi(kind):
    track = Track()
    extra = Track()
    if kind == "correct":
        track.program(0, 0, 12)
        extra.program(0, 1, 8)
        for i, name in enumerate(["C5", "E5", "G5", "C6"]):
            track.note(beats(i * 0.11), 0, NOTE[name], beats(0.42), 104 - i * 4)
            extra.note(beats(i * 0.11), 1, NOTE[name], beats(0.3), 70)
    elif kind == "wrong":
        track.program(0, 0, 12)
        track.note(0, 0, NOTE["G4"], beats(0.35), 86)
        track.note(beats(0.16), 0, NOTE["Eb4"] if "Eb4" in NOTE else 63, beats(0.55), 74)
    elif kind == "reveal":
        track.program(0, 0, 46)
        for i, name in enumerate(["C4", "E4", "G4", "B4", "C5", "E5", "G5", "C6"]):
            track.note(beats(i * 0.07), 0, NOTE[name], beats(0.55), 92 - i)
    elif kind == "tick":
        track.program(0, 0, 12)
        extra.program(0, 1, 115)
        track.note(0, 0, NOTE["C5"], beats(0.1), 90)
        extra.note(0, 1, 76, beats(0.08), 70)
    elif kind == "flip":
        track.program(0, 0, 10)
        extra.program(0, 1, 14)
        track.note(0, 0, NOTE["G5"], beats(0.16), 100)
        track.note(beats(0.09), 0, NOTE["C6"], beats(0.28), 92)
        extra.note(beats(0.04), 1, NOTE["E6"], beats(0.22), 64)
    elif kind == "join":
        track.program(0, 0, 8)
        extra.program(0, 1, 46)
        track.note(0, 0, NOTE["E5"], beats(0.18), 88)
        track.note(beats(0.12), 0, NOTE["G5"], beats(0.22), 94)
        track.note(beats(0.24), 0, NOTE["C6"], beats(0.36), 90)
        extra.note(beats(0.08), 1, NOTE["C5"], beats(0.4), 60)
    return [track, extra], 120


def prepare_wav(name, loop, tail, fade_out):
    raw = WORK / f"{name}.wav"
    trimmed = WORK / f"{name}-trim.wav"
    end = last_sound_seconds(raw) + tail
    trim_wav(raw, trimmed, end, fade_out=fade_out)
    if loop:
        looped = WORK / f"{name}-loop.wav"
        seamless_loop(trimmed, looped)
        return looped
    return trimmed


def render_song(name, tracks, tempo, loop):
    midi = WORK / f"{name}.mid"
    wav = WORK / f"{name}.wav"
    write_midi(midi, tracks, tempo)
    render_midi(midi, wav)
    prepared = prepare_wav(name, loop=loop, tail=0.55 if loop else 0.9, fade_out=0.12 if loop else 0.45)
    master(prepared, OUT / f"{name}.mp3", "music")


def render_sfx(name, kind, tail):
    tracks, tempo = sfx_midi(kind)
    midi = WORK / f"{name}.mid"
    wav = WORK / f"{name}.wav"
    write_midi(midi, tracks, tempo)
    render_midi(midi, wav)
    prepared = prepare_wav(name, loop=False, tail=tail, fade_out=0.08)
    master(prepared, OUT / f"{name}.mp3", "sfx")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    lobby, tempo, _ = lobby_tracks()
    render_song("lobby-hearth", lobby, tempo, True)
    game, tempo, _ = game_tracks()
    render_song("game-showtime", game, tempo, True)
    fanfare, tempo, _ = fanfare_tracks()
    render_song("trophy-fanfare", fanfare, tempo, False)
    render_sfx("sfx-correct", "correct", 0.55)
    render_sfx("sfx-wrong", "wrong", 0.45)
    render_sfx("sfx-reveal", "reveal", 0.7)
    render_sfx("sfx-tick", "tick", 0.18)
    render_sfx("sfx-feud-flip", "flip", 0.35)
    render_sfx("sfx-join", "join", 0.5)
    print("rendered", sorted(path.name for path in OUT.glob("*.mp3")))


if __name__ == "__main__":
    main()
