"""One user-initiated recording. No background microphone service or automatic paste."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import wave

ROOT = Path.home() / ".local/share/herdr-reader/voice"
MAC = sys.platform == "darwin"
os.umask(0o077)
os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
MODEL = ROOT / "ggml-large-v3-turbo-q5_0.bin"
WHISPER = shutil.which("whisper-cli") if MAC else ROOT / "build/bin/whisper-cli"
CAPTURE = shutil.which("ffmpeg") if MAC else ROOT / "pulse/usr/bin/parec"


def transcribe(audio):
    words = (ROOT / "words.txt").read_text().splitlines()
    prompt, fixes = [], []
    for line in words:
        if not line.strip() or line.startswith("#"):
            continue
        before, sep, after = line.partition("=>")
        if sep and before.strip():
            fixes.append((before.strip(), after.strip()))
        else:
            prompt.append(before.strip())
    cmd = [WHISPER, "-m", MODEL, "-f", audio, "-l", "auto", "-nt", "-np", "-t", "4"]
    if prompt:
        cmd.extend(["--prompt", ", ".join(prompt)[:600]])
    r = subprocess.run(cmd, capture_output=True, timeout=120)
    if r.returncode:
        sys.exit("Whisper could not transcribe this clip.")
    text = r.stdout.decode(errors="replace").strip()
    for old, new in fixes:
        text = text.replace(old, new)
    print(text)


def record(control):
    with tempfile.TemporaryDirectory(prefix="herdr-voice-") as tmp:
        clip = Path(tmp) / "speech.wav"
        if MAC:
            cmd = [CAPTURE, "-nostdin", "-loglevel", "error", "-f", "avfoundation",
                   "-i", ":default", "-t", "60", "-ac", "1", "-ar", "16000", clip]
        else:
            lib = ROOT / "pulse/usr/lib/x86_64-linux-gnu"
            os.environ["LD_LIBRARY_PATH"] = f"{lib}:{lib}/pulseaudio"
            os.environ.setdefault("PULSE_SERVER", "unix:/mnt/wslg/PulseServer")
            cmd = [CAPTURE, "--raw", "--rate=16000", "--format=s16le", "--channels=1"]
        with (Path(tmp) / "raw").open("wb") as raw:
            child = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=raw, stderr=subprocess.DEVNULL)
            start = time.monotonic()
            try:
                while time.monotonic() - start < 60:
                    state = control.read_text()
                    if state == "stop":
                        break
                    if state == "cancel" or time.time() - control.stat().st_mtime > 6:
                        return
                    if child.poll() is not None:
                        sys.exit("Capture unavailable. Check microphone permissions and input device.")
                    time.sleep(.1)
            finally:
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait()
        if not MAC:
            with wave.open(str(clip), "wb") as f:
                f.setparams((1, 2, 16000, 0, "NONE", "NONE"))
                f.writeframes((Path(tmp) / "raw").read_bytes())
        if not clip.exists() or clip.stat().st_size < 3200:
            sys.exit("No audio captured.")
        transcribe(clip)


if __name__ == "__main__":
    mode, sid = sys.argv[1:]
    if not re.fullmatch("[0-9]{10,22}", sid):
        sys.exit("Invalid recording.")
    control = ROOT / ("clip-" + sid)
    if mode == "record":
        if not MODEL.is_file() or not WHISPER or not CAPTURE or not Path(WHISPER).is_file() or not Path(CAPTURE).is_file():
            sys.exit("Run bash ~/.config/herdr-app/mods/workspace-tools/setup-voice.sh first.")
        control.touch(exist_ok=False)
        try:
            record(control)
        finally:
            control.unlink(missing_ok=True)
    elif control.is_file():
        if mode == "live":
            os.utime(control, None)
        elif mode in ("stop", "cancel"):
            control.write_text(mode)
