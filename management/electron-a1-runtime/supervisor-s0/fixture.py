"""Harmless fixture: never loads application, Electron, SQLite or native addons."""
import sys, time, subprocess
from pathlib import Path

if __name__ == '__main__':
    if len(sys.argv)!=2: raise SystemExit(90)
    mode=sys.argv[1]
    if mode=='ok': raise SystemExit(0)
    if mode=='nonzero': raise SystemExit(7)
    if mode=='slow': time.sleep(30); raise SystemExit(0)
    if mode=='child':
        # Intentionally leaves a bounded sleeper; supervisor must detect and clean it.
        subprocess.Popen([sys.executable,'-I',str(Path(__file__).resolve()),'slow'], close_fds=True)
        raise SystemExit(0)
    raise SystemExit(91)
