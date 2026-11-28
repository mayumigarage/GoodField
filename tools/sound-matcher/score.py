"""Rank candidate sounds per slot by similarity to the reference recording.

Usage: python tools/sound-matcher/score.py <video-or-audio-with-sound>
A ".raw" input is read as signed 16-bit mono PCM at 8 kHz.
Only numbers (scores and durations) are written to scores.json; no audio.
"""
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SOURCES = [ROOT / "asetts", ROOT / "packages" / "client" / "public" / "sounds"]
RATE, WINDOW, HOP = 8000, 256, 80
MIN_FRAMES, MAX_FRAMES, NFFT = 30, 100, 16384


def decode(path):
    if str(path).endswith(".raw"):
        return np.fromfile(path, dtype=np.int16).astype(np.float64)
    result = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1",
         "-ar", str(RATE), "-f", "s16le", "-"],
        capture_output=True,
    )
    return np.frombuffer(result.stdout, dtype=np.int16).astype(np.float64)


def spectrum(samples):
    if len(samples) < WINDOW:
        samples = np.pad(samples, (0, WINDOW - len(samples)))
    count = (len(samples) - WINDOW) // HOP + 1
    index = np.arange(WINDOW)[None, :] + HOP * np.arange(count)[:, None]
    return np.log1p(np.abs(np.fft.rfft(samples[index] * np.hanning(WINDOW), axis=1)))


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    reference = decode(sys.argv[1])
    if len(reference) < RATE:
        sys.exit("The reference has no audio track.")
    video = spectrum(reference)
    total = len(video)
    video = np.vstack([video, np.zeros((MAX_FRAMES, video.shape[1]))])
    video_fft = np.fft.rfft(video, NFFT, axis=0)
    sums = np.vstack([np.zeros(video.shape[1]), np.cumsum(video, axis=0)])
    squares = np.concatenate([[0], np.cumsum((video ** 2).sum(axis=1))])
    slots = json.loads((HERE / "slots.json").read_text(encoding="utf-8"))

    files = [p for source in SOURCES for p in sorted(source.rglob("*"))
             if p.suffix.lower() in (".wav", ".mp3")]
    with ThreadPoolExecutor(8) as pool:
        decoded = list(pool.map(decode, files))

    out = {}
    for number, (path, samples) in enumerate(zip(files, decoded), 1):
        duration = round(len(samples) / RATE, 2)
        loud = np.nonzero(np.abs(samples) > 300)[0]
        scores = [0] * len(slots)
        if len(loud):
            part = spectrum(samples[loud[0]:loud[0] + MAX_FRAMES * HOP + WINDOW])[:MAX_FRAMES]
            if len(part) < MIN_FRAMES:
                part = np.vstack([part, np.zeros((MIN_FRAMES - len(part), part.shape[1]))])
            m = len(part)
            part = part - part.mean()
            norm = np.linalg.norm(part) + 1e-9
            product = (video_fft * np.conj(np.fft.rfft(part, NFFT, axis=0))).sum(axis=1)
            numerator = np.fft.irfft(product, NFFT)[:total]
            window_sum = (sums[m:m + total] - sums[:total]).sum(axis=1)
            window_square = squares[m:m + total] - squares[:total]
            variance = window_square - window_sum ** 2 / (m * video.shape[1])
            # Near-silent windows would otherwise divide by almost nothing.
            correlation = numerator / (norm * np.sqrt(np.maximum(variance, 400.0)))
            for i, slot in enumerate(slots):
                first = max(0, int((slot["start"] - 0.15) * 100))
                last = min(total, max(first + 1, int((slot["end"] - 0.05) * 100)))
                scores[i] = max(0, min(100, round(float(correlation[first:last].max()) * 100)))
        out[path.relative_to(ROOT).as_posix()] = {"d": duration, "s": scores}
        if number % 200 == 0:
            print(f"{number}/{len(files)}", flush=True)

    (HERE / "scores.json").write_text(
        json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote scores for {len(out)} files")
    for i, slot in enumerate(slots):
        best = sorted(out, key=lambda key: -out[key]["s"][i])[:3]
        print(slot["no"], " ".join(f"{Path(k).name}:{out[k]['s'][i]}" for k in best))


if __name__ == "__main__":
    main()
