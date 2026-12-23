#!/usr/bin/env python3
"""Off-Iran audio-intelligence worker: BPM (aubio tempo), dominant key (aubio pitch)
and energy (ffmpeg ebur128 integrated loudness). Downloads archived audio from CDN
on EU, posts a tiny JSON to the Iran API; no audio crosses Iran."""
import argparse, json, math, os, re, subprocess, tempfile, time, urllib.request

def load_env(path):
    out = {}
    if path and os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            s = line.strip()
            if s and not s.startswith("#") and "=" in s:
                k, v = s.split("=", 1); out[k.strip()] = v.strip().strip('"').strip("'")
    out.update(os.environ)
    return out

def api(env, method, path, payload=None):
    base = (env.get("KANZHE_API_BASE") or "https://kanzhe.ir").rstrip("/")
    key = env.get("ARCHIVE_WORKER_KEY", "").strip()
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers={"x-archive-worker-key": key, "Content-Type": "application/json", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

def analyze(tmp_audio):
    wav = tmp_audio + ".wav"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", tmp_audio, "-ac", "1", "-ar", "22050", wav], check=True, timeout=90, capture_output=True)
    bpm = None; key = None; energy = None
    try:
        t = subprocess.run(["aubio", "tempo", "-i", wav], capture_output=True, text=True, timeout=60).stdout.strip().splitlines()
        for line in reversed(t):
            m = re.search(r"(\d+(?:\.\d+)?)", line)
            if m:
                val = float(m.group(1))
                if 40 <= val <= 230: bpm = val; break
    except Exception: pass
    try:
        p = subprocess.run(["aubio", "pitch", "-i", wav], capture_output=True, text=True, timeout=60).stdout.strip().splitlines()
        counts = {}
        for line in p:
            parts = line.split()
            if len(parts) < 2: continue
            try: f = float(parts[1])
            except ValueError: continue
            if 30 <= f <= 3000:
                pc = int(round(69 + 12 * math.log2(f / 440.0))) % 12
                counts[pc] = counts.get(pc, 0) + 1
        if counts: key = NOTE_NAMES[max(counts, key=counts.get)]
    except Exception: pass
    try:
        out = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", wav, "-filter:a", "ebur128", "-f", "null", "-"], capture_output=True, text=True, timeout=90).stderr
        m = re.findall(r"I:\s+(-?\d+(?:\.\d+)?)\s+LUFS", out)
        if m:
            lufs = float(m[-1]); energy = max(0.0, min(1.0, (lufs + 30.0) / 25.0))
    except Exception: pass
    try: os.unlink(wav)
    except OSError: pass
    return bpm, key, energy

def process(env, t):
    fd, tmp = tempfile.mkstemp(prefix="kanzhe-audio-", suffix=".bin"); os.close(fd)
    try:
        req = urllib.request.Request(t["audioUrl"], headers={"User-Agent": "KanzheAudioWorker/1.0"})
        with urllib.request.urlopen(req, timeout=90) as r, open(tmp, "wb") as f:
            while True:
                chunk = r.read(256 * 1024)
                if not chunk: break
                f.write(chunk)
        bpm, key, energy = analyze(tmp)
        payload = {"trackId": t["id"]}
        if bpm is not None: payload["bpm"] = bpm
        if key is not None: payload["musicalKey"] = key
        if energy is not None: payload["energy"] = energy
        api(env, "POST", "/api/v1/internal/audio/apply", payload)
        return payload
    finally:
        try: os.unlink(tmp)
        except OSError: pass

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default="/opt/kanzhe-archive/.env")
    ap.add_argument("--limit", type=int, default=10)
    args = ap.parse_args()
    env = load_env(args.env)
    done = 0; failed = 0; remaining = args.limit
    print(json.dumps({"event": "start", "limit": args.limit}), flush=True)
    while remaining > 0:
        payload = api(env, "GET", f"/api/v1/internal/audio/pending?limit={min(10, remaining)}")
        tracks = payload.get("tracks") or []
        if not tracks:
            # If pending page couldn't resolve any URL, mark skipped rows then stop to avoid a tight loop.
            break
        for t in tracks:
            if remaining <= 0: break
            try:
                r = process(env, t)
                done += 1
                print(json.dumps({"event": "analyzed", **r}), flush=True)
            except Exception as e:
                failed += 1
                print(json.dumps({"event": "failed", "id": t.get("id"), "error": str(e)[:180]}), flush=True)
                # mark checked so one bad file doesn't stall the queue forever
                try: api(env, "POST", "/api/v1/internal/audio/apply", {"trackId": t["id"]})
                except Exception: pass
            remaining -= 1
        if len(tracks) < min(10, remaining + len(tracks)):
            break
    print(json.dumps({"event": "done", "analyzed": done, "failed": failed}), flush=True)

if __name__ == "__main__":
    main()
