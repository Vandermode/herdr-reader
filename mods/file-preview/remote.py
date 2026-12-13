# Sent as one argv value via hc. Render in memory; never write to the server.
import os, re, subprocess, sys
file, page = sys.argv[1:]
def fail(message):
    sys.exit(message)
if not os.path.isabs(file) or not os.path.isfile(file) or not file.lower().endswith('.pdf'):
    fail("远端 PDF 不存在或无法访问。")
def poppler(*args):
    try:
        result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env=dict(os.environ, LC_ALL='C'), timeout=22)
    except FileNotFoundError:
        fail("远端缺少 Poppler (pdfinfo / pdftoppm)。")
    except subprocess.TimeoutExpired:
        fail("远端 PDF 渲染超时。")
    if result.returncode:
        fail("无法打开 PDF，文件可能加密或损坏。")
    return result.stdout
match = re.search(rb'^Pages:\s+(\d+)', poppler('pdfinfo',file), re.M)
if not match or not 1 <= int(page) <= int(match[1]):
    fail("页码超出范围。")
# Leave headroom under the independent 8 MiB exec response limit.
for pixels in ('2600', '1750'):
    png = poppler('pdftoppm','-cropbox','-singlefile','-f',page,'-l',page,
                  '-scale-to',pixels,'-png',file)
    if len(png) < 7400000:
        sys.stdout.buffer.write(match[1]+b'\n'+png)
        break
else:
    fail("单页图像过大。")
