"""Read-only transfer endpoint. Executed as python3 -I -c with path arguments."""
import json
import os
from pathlib import Path
import stat
import sys

action, name, *args = sys.argv[1:]
root = Path(name)
if not root.is_absolute() or root == Path("/") and action != "browse":
    sys.exit("Select a file or a subfolder.")


def stamp(s):
    return [s.st_size, s.st_dev, s.st_ino, s.st_mtime_ns, s.st_ctime_ns]


if action == "browse":
    items = []
    for f in root.iterdir():
        if f.name.startswith(".") or f.is_symlink():
            continue
        if f.is_file() or f.is_dir():
            items.append([f.name, f.is_dir()])
        if len(items) == 300:
            break
    print(json.dumps(sorted(items, key=lambda v: (not v[1], v[0]))))
elif action == "scan":
    entries = []

    def scan(path):
        if len(entries) >= 20000:
            sys.exit("Select a smaller folder (20,000 entries maximum).")
        info = path.lstat()
        if stat.S_ISDIR(info.st_mode):
            entries.append([str(path.relative_to(root)), None])
            for f in sorted(path.iterdir()):
                scan(f)
        elif stat.S_ISREG(info.st_mode):
            entries.append([str(path.relative_to(root)), stamp(info)])
        else:
            sys.exit("Links and special files are not supported.")

    scan(root)
    print(json.dumps(entries))
elif action == "chunk":
    rel, version, offset = args
    path = root / rel
    if path.resolve(strict=True) != root.resolve(strict=True) / rel:
        sys.exit("Path changed.")
    expected = json.loads(version)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        def check():
            s = os.fstat(f.fileno())
            if not stat.S_ISREG(s.st_mode) or stamp(s) != expected:
                sys.exit("Source changed. Start a new download.")
        check()
        f.seek(int(offset))
        data = f.read(4 * 1024 * 1024)
        check()
        sys.stdout.buffer.write(data)
