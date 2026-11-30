"""Compare two caches produced by the unchanged temporal/capture.mjs.

Capture once with the player from c29818f and once with the current renderer.
Run: python3 check_disabled.py OLD_CACHE NEW_CACHE --out baseline-equivalence.json
The UI's disabled composition identity is tested separately in vtuber-motion.test.mjs.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

from PIL import Image


HERE = Path(__file__).resolve().parent
WINDOW = HERE.parents[2]
ROOT = WINDOW.parents[1]
BEFORE = 'c29818f63df46e13e4754fc9af5ba774fd7454a5'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def at_baseline(path):
    relative = path.relative_to(ROOT).as_posix()
    return subprocess.check_output(['git', 'show', f'{BEFORE}:{relative}'], cwd=ROOT)


def verify(cache, archived):
    data = (cache / 'manifest.json').read_bytes()
    manifest = json.loads(data)
    if manifest['schema'] != 'luis.temporal-captures.v1':
        raise ValueError('Expected the temporal capture format.')
    script = HERE.parent / 'temporal' / 'capture.mjs'
    if manifest['captureScriptSha256'] != sha(at_baseline(script)):
        raise ValueError('The historical capture program is required.')
    for name, digest in manifest['sourcesSha256'].items():
        path = (WINDOW / name.removeprefix('/')).resolve()
        path.relative_to(WINDOW)
        content = at_baseline(path) if archived else path.read_bytes()
        if sha(content) != digest:
            raise ValueError(f'Source differs from capture: {name}')
    digests = {f['rgbaSha256'] for clip in manifest['clips'] for f in clip['frames']}
    if len(digests) != manifest['uniqueRgbaFrames']:
        raise ValueError('Unique image count differs.')
    for digest in sorted(digests):
        with Image.open(cache / 'frames' / (digest + '.png')) as im:
            if im.size != (manifest['width'], manifest['height']) or sha(im.convert('RGBA').tobytes()) != digest:
                raise ValueError(f'File differs from captured RGBA: {digest}')
    return manifest, sha(data)


def compare(before_cache, after_cache):
    old, old_sha = verify(before_cache, archived=True)
    new, new_sha = verify(after_cache, archived=False)
    header = ('schema','width','height','fps','durationMs','viewport','browser','captureScriptSha256')
    if any(old[k] != new[k] for k in header):
        raise ValueError('Run both captures with the same browser, program, timing, and viewport.')
    if len(old['clips']) != 8 or len(new['clips']) != 8:
        raise ValueError('All eight historical gestures are required.')
    runs = []
    for a,b in zip(old['clips'], new['clips'], strict=True):
        keys = ('id','split','actions','eventCount','eventsSha256','common30HzVerified')
        if any(a[k] != b[k] for k in keys):
            raise ValueError('Gesture/event stream or 30 Hz checks differ.')
        pairs = list(zip(a['frames'], b['frames'], strict=True))
        if len(pairs) != 151 or b['common30HzVerified'] != 76:
            raise ValueError('The original 2.5 s × 60/30 Hz timing grid is required.')
        wrong_pixels, wrong_state = [], []
        for i,(f,g) in enumerate(pairs):
            if f['tMs'] != g['tMs']:
                raise ValueError(f'Frame time mismatch in {b["id"]}: {i}')
            if f['rgbaSha256'] != g['rgbaSha256']:
                wrong_pixels.append(i)
            if any(f[k] != g[k] for k in ('skull','zone','phase')):
                wrong_state.append(i)
        def tape_hash(clip):
            return sha(b''.join(bytes.fromhex(f['rgbaSha256']) for f in clip['frames']))
        runs.append(dict(gesture=b['id'], eventsSha256=b['eventsSha256'], eventCount=b['eventCount'],
                         frames60=len(pairs), independent30=b['common30HzVerified'],
                         beforeSequenceSha256=tape_hash(a), afterSequenceSha256=tape_hash(b),
                         unequalPixelIndices60=wrong_pixels, unequalPixelIndices30=[i//2 for i in wrong_pixels if i%2==0],
                         unequalPoseOrPhaseIndices60=wrong_state))
    previous_score = WINDOW/'ios-player/diagnostics/results/final/frozen-regression.json'
    archived_sha = json.loads(at_baseline(previous_score))['captureManifestSha256']
    return dict(schema='luis.vtuber-disabled-equivalence.v1', beforeCommit=BEFORE,
                method='Production gesture and renderer directly sampled by the frozen temporal/capture.mjs. '
                       'Each cache separately renders 30 Hz and validates it against the common 60 Hz times. '
                       'Checksums compared at identical input times on both arms use decoded 570x475 RGBA, including alpha. '
                       'Sequence digest hashes concatenated binary SHA-256 values in frame order. '
                       'This replay bypasses browser event delivery and the optional expression compositor; '
                       'the latter returns the original frame when disabled (vtuber-motion.test.mjs).',
                browser=old['browser'], canvas=[old['width'],old['height']], captureScriptSha256=old['captureScriptSha256'],
                baselineManifestSha256=old_sha, archivedBaselineManifestSha256=archived_sha,
                matchesArchivedBaselineManifest=(old_sha==archived_sha), candidateManifestSha256=new_sha,
                sources=dict(before=old['sourcesSha256'],candidate=new['sourcesSha256']),
                distinctImagesIndependentlyDecoded=[old['uniqueRgbaFrames'],new['uniqueRgbaFrames']],
                total60=sum(r['frames60'] for r in runs),independentCommon30=sum(r['independent30'] for r in runs),
                runs=runs,passed=all(not r['unequalPixelIndices60'] and not r['unequalPoseOrPhaseIndices60'] for r in runs))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('before', type=Path)
    p.add_argument('after', type=Path)
    p.add_argument('--out', type=Path, required=True)
    args = p.parse_args()
    report = compare(args.before, args.after)
    args.out.write_text(json.dumps(report, indent=2, allow_nan=False)+'\n')
    print(json.dumps({k:report[k] for k in ('total60','independentCommon30','matchesArchivedBaselineManifest','passed')}))
    raise SystemExit(0 if report['passed'] else 1)
