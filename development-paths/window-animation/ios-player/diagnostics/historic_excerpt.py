"""Archive the historical native observations used by the edit with lossless decoded YUV."""
import argparse
import hashlib
import json
from fractions import Fraction
from pathlib import Path
import subprocess


def stamps(path):
    meta = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_streams',
        '-show_entries', 'stream=time_base:frame=pts', '-of', 'json', str(path)]))
    unit = Fraction(meta['streams'][0]['time_base'])
    return [int(f['pts']) * unit for f in meta['frames']]


def plane_hashes(path, filters=()):
    output = subprocess.check_output([
        'ffmpeg', '-v', 'error', '-i', str(path), *filters, '-an', '-fps_mode', 'passthrough',
        '-pix_fmt', 'yuv420p', '-f', 'framehash', '-hash', 'sha256', '-'], text=True)
    return [line.split(',')[-1].strip() for line in output.splitlines() if not line.startswith('#')]


def archive(movie, report, out):
    source = json.loads(report.read_text())
    if hashlib.sha256(movie.read_bytes()).hexdigest() != source['nativeSha256']:
        raise ValueError('Source movie differs from the historical acquisition')
    ids = [r['rawFrame'] for r in source['frames']]
    first, last = min(ids), max(ids)
    clip = out.with_suffix('.mp4')
    vf = f"select='between(n,{first},{last})',setpts=PTS-STARTPTS"
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(movie), '-vf', vf, '-an',
        '-fps_mode', 'passthrough', '-enc_time_base', '1:600', '-video_track_timescale', '600',
        '-c:v', 'libx264', '-preset', 'fast', '-qp', '0', '-bf', '0', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', str(clip)], check=True)
    original = stamps(movie)[first:last+1]
    pixels = plane_hashes(movie, ['-vf', vf])
    if [t - original[0] for t in original] != stamps(clip) or pixels != plane_hashes(clip):
        raise ValueError('The archived YUV planes or their native presentation spacing differ')
    out.write_text(json.dumps(dict(nativeSha256=source['nativeSha256'], file=clip.name,
        sha256=hashlib.sha256(clip.read_bytes()).hexdigest(), format='native 1206x2622 yuv420p',
        note='Consecutive native display observations covering all three shipped interactions. '
             'Decoded YUV planes and relative PTS verified exactly. ffplay can play the lossless H.264 stream.',
        frames=[dict(archiveFrame=k, nativeFrame=first+k, nativePtsSec=str(t), yuvSha256=pixels[k])
                for k,t in enumerate(original)]), indent=2)+'\n')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ('movie','report','out'):
        cli.add_argument('--'+name, type=Path, required=True)
    a = cli.parse_args()
    archive(a.movie, a.report, a.out)
