"""Run a download through hc exec and two scratch Core sessions. No SSH or production state."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time

WORKER = Path(__file__).resolve().parents[1] / "mods/workspace-tools/transfer.py"


def verify(home, binary):
    bindir = home / ".local/bin"
    bindir.mkdir(parents=True)
    for name in ("hc", "herdr-core"):
        (bindir / name).symlink_to(binary)
    runtime = home / "r"
    runtime.mkdir(mode=0o700)
    suffix = secrets.token_hex(3)
    local, remote = "dl" + suffix, "src" + suffix
    env = dict(HOME=str(home), USER=os.environ["USER"], PATH=str(bindir) + ":/usr/bin:/bin",
               XDG_RUNTIME_DIR=str(runtime), XDG_STATE_HOME=str(home / "state"),
               XDG_CONFIG_HOME=str(home / "config"), SHELL="/bin/sh", LANG="en_US.UTF-8")

    def call(*args, session=local):
        result = subprocess.run([bindir / "hc", *args], env=dict(env, HC_SESSION=session),
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=30, cwd=home)
        if result.returncode:
            raise RuntimeError((result.stderr or result.stdout).decode(errors="replace")[:300])
        return result.stdout

    def invoke(*args):
        return call("exec", "--", sys.executable, "-I", WORKER, *args)

    origin = home / "data with spaces"
    origin.mkdir()
    dest = home / "downloads"
    dest.mkdir()
    sample = bytes(range(256)) * 16385
    (origin / "sample.bin").write_bytes(sample)
    sessions = []
    try:
        for session in (remote, local):
            call("server", "start", session=session)
            sessions.append(session)
        peer = json.loads(call("server", "status", "--json", session=remote))["core"]["id"]
        added = json.loads(call("machine", "add", "--via", "sh -c", "--name", "fixture",
                                "--session", remote, "--json"))
        assert added["id"] == peer
        for _ in range(100):
            if json.loads(call("machine", "ls", "--json"))["machines"][0]["state"] == "connected":
                break
            time.sleep(.1)
        else:
            raise TimeoutError("Scratch Core did not connect")
        invoke("start", "fixture", origin, dest)
        for _ in range(160):
            item, = json.loads(invoke("list"))
            if item["status"] not in ("Checking", "Downloading"):
                break
            time.sleep(.1)
        assert item["status"] == "Completed", (item["status"], item.get("error"))
        assert (dest / origin.name / "sample.bin").read_bytes() == sample
        for _ in range(60):
            if not json.loads(call("ls", "--all", "--json"))["terminals"]:
                break
            time.sleep(.1)
        else:
            raise AssertionError("Transfer left a terminal behind")
        print("PASS: hc exec returned, the multi-chunk download completed and its worker was removed.")
    finally:
        for session in reversed(sessions):
            call("server", "stop", session=session)


if __name__ == "__main__":
    path = shutil.which("hc")
    if not path:
        sys.exit("Put the test hc on PATH.")
    with tempfile.TemporaryDirectory(prefix="hdt-", dir="/var/tmp") as temp:
        verify(Path(temp).resolve(), Path(path).resolve())
