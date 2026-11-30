"""Repeat the isolated early-press timer trial using the standard capture.py options."""
import hashlib
import subprocess
import sys
from pathlib import Path

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
import capture

stage=capture.stage


def stage_trial(work,ref,pixels):
    sources=stage(work,ref,pixels)
    subprocess.run(['patch','-s','-p1','-i',str(HERE/'early-press.patch')],cwd=work,check=True)
    player=work/'skeletal-player/player.mjs'
    sources['experimentInstrumentedPlayerSha256']=hashlib.sha256(player.read_bytes()).hexdigest()
    return sources


if __name__=='__main__':
    capture.stage=stage_trial
    capture.main()
