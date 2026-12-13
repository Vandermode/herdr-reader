import sys,os,stat
p,version,offset = sys.argv[1:]
if not stat.S_ISREG(os.stat(p).st_mode): sys.exit("Expected a regular file")
with open(p,"rb") as f:
    def stamp():
        s=os.fstat(f.fileno())
        return "%d:%d:%d:%d:%d"%(s.st_size,s.st_dev,s.st_ino,s.st_mtime_ns,s.st_ctime_ns)
    if version=="stat":
        print(stamp())
    else:
        if stamp()!=version: sys.exit("File changed. Please retry.")
        f.seek(int(offset))
        data=f.read(4*1024*1024)
        if stamp()!=version: sys.exit("File changed during transfer. Please retry.")
        sys.stdout.buffer.write(data)
