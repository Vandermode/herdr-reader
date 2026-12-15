"""Build one passive, offline page. Runs by argv on the machine holding the source."""
import base64
from html import escape
from html.parser import HTMLParser
import os
from pathlib import Path
import re
import stat
import sys
from urllib.parse import unquote, urlsplit

MAX_BYTES = 8 * 1024 * 1024
TAGS = set("p section aside header footer main nav article div span br hr pre code b i u em strong small sup sub kbd blockquote ul ol li dl dt dd table thead tbody tfoot th td tr caption colgroup col figure figcaption img h1 h2 h3 h4 h5 h6 details summary style title".split())
IMAGES = {"png", "jpg", "jpeg", "gif", "webp", "avif"}
ATTRS = set("class id style alt title width height colspan rowspan open lang dir".split())


class Page(HTMLParser):
    def __init__(self, root):
        super().__init__()
        self.root = root
        self.remaining = MAX_BYTES
        self.count = 0
        self.style = False
        self.out = ['<!doctype html><meta charset=utf-8>',
                    """<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">"""]

    def asset(self, ref, css=False, base=None):
        if self.count >= 48 or not ref or "\\" in ref:
            return ""
        self.count += 1
        try:
            url = urlsplit(ref)
            name = unquote(url.path)
            if url.scheme or url.netloc or name.startswith("/") or ".." in Path(name).parts:
                return ""
            path = ((base or self.root) / name).resolve(strict=True)
            path.relative_to(self.root)
            kind = path.suffix[1:].lower()
            if kind not in ({"css"} if css else IMAGES):
                return ""
            info = path.stat()
            if info.st_size > self.remaining or not stat.S_ISREG(info.st_mode):
                return ""
            with path.open("rb") as f:
                data = f.read(self.remaining + 1)
            if len(data) > self.remaining:
                return ""
            self.remaining -= len(data)
            if css:
                return self.css(data.decode("utf8", "replace"), path.parent)
            return "data:image/" + ("jpeg" if kind == "jpg" else kind) + ";base64," + base64.b64encode(data).decode()
        except (OSError, ValueError, RuntimeError):
            return ""

    def css(self, text, base):
        return re.sub(r"""url\(\s*['"]?([^'")]{1,512})['"]?\s*\)""",
                      lambda m: "url(" + self.asset(m[1], base=base) + ")",
                      text.replace("<", r"\3c "), flags=re.I)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "link" and a.get("rel") == "stylesheet":
            self.out.append("<style>" + self.asset(a.get("href"), True) + "</style>")
        if tag not in TAGS:
            return
        self.style = tag == "style"
        out = {k: v or "" for k, v in attrs if k in ATTRS}
        if tag == "img":
            out["src"] = self.asset(a.get("src"))
        self.out.append("<" + tag + "".join(' %s="%s"' % (k, escape(v)) for k, v in out.items()) + ">")

    def handle_endtag(self, tag):
        if tag in TAGS:
            self.out.append("</" + tag + ">")
        self.style = False

    def handle_data(self, data):
        if self.lasttag != "script":
            self.out.append(self.css(data, self.root) if self.style else escape(data))


if __name__ == "__main__":
    path = Path(sys.argv[1]).resolve(strict=True)
    if not path.is_file() or path.stat().st_size > 2 * 1024 * 1024:
        sys.exit("Static HTML preview requires a regular page of at most 2 MiB.")
    page = Page(path.parent)
    page.feed(path.read_text(encoding="utf8", errors="replace"))
    page.close()
    sys.stdout.buffer.write("".join(page.out).encode("utf8"))
