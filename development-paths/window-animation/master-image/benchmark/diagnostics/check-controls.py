"""Replay the old weights and an almost static rig against the current gesture gate."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from PIL import Image

DIAGNOSTICS = Path(__file__).resolve().parent
ROOT = DIAGNOSTICS.parents[2]
REPO_PATH = 'development-paths/window-animation'
OLD_REVISION = 'c91327a'
GEOMETRY = ['triangles', 'reversedOrCollapsed', 'positiveAnisotropyAtLeast3', 'minDeterminant']


def run_control(case, scratch):
    project = scratch / case
    shutil.copytree(ROOT, project, ignore=shutil.ignore_patterns('node_modules', '__pycache__'))
    for zone in ('head', 'left', 'right'):
        relative = Path('examples/apricot/layers') / f'weight-{zone}.png'
        target = project / relative
        if case == 'legacy':
            target.write_bytes(subprocess.check_output(
                ['git', 'show', f'{OLD_REVISION}:{REPO_PATH}/{relative}'], cwd=ROOT))
        else:
            with Image.open(target) as original:
                frozen = original.point(lambda weight: round(.02 * weight))
            frozen.save(target)
    output = project / DIAGNOSTICS.relative_to(ROOT) / 'apricot-warp-current.json'
    output.unlink(missing_ok=True)
    env = dict(os.environ)
    if not env.get('LUIS_PLAYWRIGHT_MODULE'):
        env['LUIS_PLAYWRIGHT_MODULE'] = subprocess.check_output(
            ['node', '-p', "require.resolve('playwright')"], cwd=DIAGNOSTICS, text=True).strip()
    result = subprocess.run(['node', str(output.with_name('check-warp.mjs')), '--write'], cwd=project,
                            env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if result.returncode != 1 or not output.exists():
        raise RuntimeError(f'{case} did not produce the expected rejected report\n{result.stdout}')
    report = json.loads(output.read_text())
    if report['pass'] or report['sameArt']['sha256'] != report['sameArt']['expectedSHA256']:
        raise RuntimeError(f'{case} must preserve the artwork and fail the gesture gate')
    return report


def main():
    old = json.loads((DIAGNOSTICS / 'apricot-warp.json').read_text())['rows']
    with tempfile.TemporaryDirectory() as directory:
        scratch = Path(directory)
        legacy = run_control('legacy', scratch)
        rows = lambda values: [(r['zone'], r['pose'], *(r[k] for k in GEOMETRY)) for r in values]
        if rows(legacy['rows']) != rows(old):
            raise RuntimeError('replayed geometry differs from the stored 0.1.0 measurements')
        print('Old weights reproduced all 36 historical rows and were rejected.')
        frozen = run_control('near-frozen', scratch)
        expected = {f'{zone}/{pose} insufficient local gesture response'
                    for zone in ('head', 'left', 'right') for pose in ('press', 'drag-15', 'drag-30')}
        if set(frozen['violations']) != expected:
            raise RuntimeError(f"unexpected weak-motion results: {frozen['violations']}")
        print('2% weight control passed geometry and failed all nine gesture-response checks.')


if __name__ == '__main__':
    main()
