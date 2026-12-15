"""Core-managed, resumable downloads. Keep control files private and publish without replacement."""
import base64
import ctypes
import errno
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time

os.umask(0o077)
ROOT = Path.home() / ".cache/herdr-reader/transfers"
HC = Path.home() / ".local/bin/hc"
REMOTE = Path(__file__).with_name("remote.py").read_text()
CHUNK = 4 * 1024 * 1024


def save(path, data):
    tmp = path.with_suffix(".new")
    tmp.write_text(json.dumps(data))
    tmp.replace(path)


def remote(machine, *args):
    if not machine or machine.startswith("-") or any(ord(c)<32 for c in machine):
        raise ValueError("Select a connected machine.")
    r = subprocess.run([HC, "exec", "--on", machine, "--", "python3", "-I", "-c", REMOTE, *args],
                       capture_output=True, timeout=120)
    if r.returncode:
        raise ValueError(r.stderr.decode(errors="replace").strip().split("\n")[-1][:160] or "Machine unavailable")
    return r.stdout


def publish(src, dest):
    if src.name != "data" or src.parent.parent != dest.parent or src.resolve() != src or dest.resolve() != dest:
        raise ValueError("Unexpected transfer location.")
    libc = ctypes.CDLL(None, use_errno=True)
    a, b = os.fsencode(src), os.fsencode(dest)
    # RENAME_EXCL on Darwin and RENAME_NOREPLACE on Linux/WSL.
    result = libc.renamex_np(a, b, 4) if sys.platform == "darwin" else libc.renameat2(-100, a, -100, b, 1)
    if (result and ctypes.get_errno() in (errno.EINVAL, errno.ENOTSUP, errno.ENOSYS)
            and re.match(r"^/mnt/[a-z]/", str(dest))):
        # DrvFS rejects RENAME_NOREPLACE. Both .NET moves fail if the name exists.
        paths = [subprocess.check_output(["/usr/bin/wslpath", "-w", p], text=True).strip() for p in (src, dest)]
        payload = base64.b64encode(json.dumps(paths).encode()) + b"\n"
        command = (
            "$ErrorActionPreference='Stop';"
            "$p=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())));"
            "if([IO.Directory]::Exists($p[0])){[IO.Directory]::Move($p[0],$p[1])}"
            "else{[IO.File]::Move($p[0],$p[1])}"
        )
        r = subprocess.run(["/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
                            "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", command],
                           input=payload, capture_output=True, timeout=30)
        if r.returncode == 0 and dest.exists() and not src.exists():
            return
    if result:
        raise OSError(ctypes.get_errno(), "Could not publish. Check for an existing destination.")


def component(name):
    if (name in ("", ".", "..") or re.search(r'[\\/:*?"<>|\x00-\x1f]', name)
            or name.endswith((" ", ".")) or re.match(r"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", name, re.I)):
        raise ValueError("Unsupported file name.")
    return name


def validate(entries):
    known = set()
    if not entries or entries[0][0] != "." or len(entries) > 20000:
        raise ValueError("Invalid remote folder.")
    for rel, stamp in entries:
        if rel != ".":
            for part in rel.split("/"):
                component(part)
            if str(Path(rel).parent).casefold() not in known:
                raise ValueError("Invalid folder order.")
        if rel.casefold() in known:
            raise ValueError("Duplicate file names.")
        known.add(rel.casefold())
        if stamp is not None and (len(stamp) != 5 or not all(type(x) is int for x in stamp) or stamp[0] < 0):
            raise ValueError("Invalid file version.")


def copy(job, state):
    machine, source = state["on"], state["file"]
    dest = Path(state["dest"])
    partial = dest.parent / (".herdr-" + job.name)
    if os.path.lexists(dest):
        raise ValueError("Destination exists. Choose another folder.")
    manifest = job / "manifest"
    entries = json.loads(remote(machine, "scan", source))
    validate(entries)
    if manifest.exists():
        if entries != json.loads(manifest.read_text()):
            raise ValueError("Source changed. Start a new download.")
        if partial.is_symlink() or not partial.is_dir() or not (partial / "owner").is_file() or (partial / "owner").read_text() != state["owner"]:
            raise ValueError("Partial folder changed.")
    else:
        partial.mkdir(mode=0o700)
        (partial / "owner").write_text(state["owner"])
        save(manifest, entries)
    root = partial / "data"
    total = sum(stamp[0] for _, stamp in entries if stamp)
    started, done, added = time.monotonic(), 0, 0
    state.update(total=total, status="Downloading", error="")
    save(job / "status", state)
    if shutil.disk_usage(partial).free < total - state["done"]:
        raise ValueError("Insufficient free space.")
    for rel, stamp in entries:
        path = root / rel
        if path.is_symlink() or path.resolve() != path:
            raise ValueError("Unsafe partial path.")
        if stamp is None:
            path.mkdir(exist_ok=True)
            continue
        fd = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        with os.fdopen(fd, "ab") as f:
            info = os.fstat(fd)
            pos = info.st_size
            if info.st_nlink != 1 or pos > stamp[0] or not path.is_file():
                raise ValueError("Invalid partial file.")
            done += pos
            while pos < stamp[0]:
                if (job / "pause").exists():
                    state.update(status="Paused", done=done)
                    return
                data = remote(machine, "chunk", source, rel, json.dumps(stamp), str(pos))
                if len(data) != min(CHUNK, stamp[0] - pos):
                    raise ValueError("Incomplete chunk. Resume to retry.")
                f.write(data)
                f.flush()
                added += len(data)
                pos += len(data)
                done += len(data)
                state.update(done=done, speed=round(added / max(.01, time.monotonic() - started)))
                save(job / "status", state)
    if json.loads(remote(machine, "scan", source)) != entries:
        raise ValueError("Source changed. Start a new download.")
    if (job / "pause").exists():
        state["status"] = "Paused"
        return
    # A resumed folder may have been edited locally. Never publish extra entries.
    if root.is_dir():
        actual = {str(p.relative_to(root)) for p in root.rglob("*")}
        if actual != {rel for rel, _ in entries if rel != "."}:
            raise ValueError("Partial folder contents changed.")
    publish(root, dest)
    state.update(status="Completed", done=total)
    (partial / "owner").unlink()
    partial.rmdir()


def lock(job, *, wait=False):
    handle = (job / "lock").open("a")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
    except OSError:
        handle.close()
        raise
    return handle


def pending(state):
    return bool(state.get("request")) and 0 <= time.time() - state.get("requested", 0) < 15


def launch(job):
    # Core reaps the entire process tree of an exec when that command exits.
    # Ask the same Core to own a background run without a parent or workspace
    # labels. Its temporary terminal is removed automatically when it exits.
    with lock(job):
        state = json.loads((job / "status").read_text())
        if state["status"] == "Completed":
            return
        if pending(state):
            raise ValueError("Already starting.")
        (job / "pause").unlink(missing_ok=True)
        request = secrets.token_hex(12)
        state.update(status="Checking", speed=0, error="", request=request, requested=time.time())
        save(job / "status", state)
        try:
            subprocess.run([HC, "run", "--bg", "--rm", "--no-parent", "--no-notify", "--",
                            sys.executable, "-I", str(Path(__file__).resolve()), "worker", job.name, request],
                           stdin=subprocess.DEVNULL, capture_output=True, timeout=10, check=True)
        except (OSError, subprocess.SubprocessError) as exc:
            state.update(status="Failed", request=None, error="Herdr Core could not start the download. Resume to retry.")
            save(job / "status", state)
            raise ValueError(state["error"]) from exc


def worker(job, request):
    with lock(job, wait=True):
        state = json.loads((job / "status").read_text())
        if state.get("request") != request or state["status"] != "Checking":
            return
        state.pop("request")
        state.pop("requested", None)
        save(job / "status", state)
        try:
            copy(job, state)
        except Exception as exc:
            state.update(status="Failed", error=str(exc)[:180])
        save(job / "status", state)


def main(action, *args):
    ROOT.mkdir(parents=True, exist_ok=True)
    if action == "browse":
        print(remote(args[0], "browse", args[1]).decode())
        return
    if action == "list":
        items = []
        for p in sorted(ROOT.glob("*/status"), key=lambda p: p.parent.stat().st_ctime, reverse=True):
            state = json.loads(p.read_text())
            if state["status"] in ("Checking", "Downloading"):
                try:
                    with lock(p.parent):
                        state = json.loads(p.read_text())
                        if state["status"] in ("Checking", "Downloading") and not pending(state):
                            state["status"] = "Interrupted"
                except BlockingIOError:
                    pass
            state.pop("owner", None)
            state.pop("request", None)
            items.append(state)
        print(json.dumps(items))
        return
    if action == "start":
        machine, source, folder = args
        if re.match(r"^[a-zA-Z]:[\\/]", folder):
            folder = subprocess.check_output(["/usr/bin/wslpath", "-u", folder], text=True).strip()
        if not Path(folder).is_absolute() or not Path(folder).is_dir() or not Path(source).is_absolute():
            raise ValueError("Choose a destination and an absolute source path.")
        dest = Path(folder).resolve() / component(Path(source).name)
        if os.path.lexists(dest):
            raise ValueError("Destination already exists.")
        job = ROOT / secrets.token_hex(12)
        job.mkdir()
        save(job / "status", dict(id=job.name, on=machine, file=source, dest=str(dest), done=0,
                                  total=0, status="Checking", owner=secrets.token_hex(20)))
        launch(job)
        return
    if not re.fullmatch("[a-f0-9]{24}", args[0]):
        raise ValueError("Invalid transfer.")
    job = ROOT / args[0]
    if action == "worker":
        worker(job, args[1])
    elif action == "pause":
        (job / "pause").touch()
    elif action == "resume":
        launch(job)
    elif action == "hide":
        with lock(job):
            if pending(json.loads((job / "status").read_text())):
                raise ValueError("Wait for the transfer to start.")
            (job / "status").rename(job / "hidden")
    elif action == "show":
        dest = Path(json.loads((job / "status").read_text())["dest"])
        if sys.platform == "darwin":
            subprocess.run(["/usr/bin/open", "-R", dest], check=True)
        else:
            folder = subprocess.check_output(["/usr/bin/wslpath", "-w", dest.parent], text=True).strip()
            subprocess.run(["/mnt/c/Windows/explorer.exe", folder])


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except Exception as e:
        sys.exit(str(e)[:200])
