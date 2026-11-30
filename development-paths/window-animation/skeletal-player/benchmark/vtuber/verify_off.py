"""Render the same show in an isolated copy of the actual pre-VTuber player."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import shutil

HERE=Path(__file__).resolve().parent
BASELINE='c29818f63df46e13e4754fc9af5ba774fd7454a5'


def run(cache,tapes):
    with tempfile.TemporaryDirectory(prefix='vtuber-before-') as tmp:
        root=Path(tmp)
        with subprocess.Popen(['git','archive',BASELINE+':development-paths/window-animation','skeletal-player',
                               'examples/apricot','touch.mjs'],cwd=HERE.parents[4],stdout=subprocess.PIPE) as source:
            subprocess.run(['tar','-xf','-','-C',tmp],stdin=source.stdout,check=True)
            if source.wait()!=0:raise RuntimeError('Cannot extract pinned pre-VTuber source')
        here=root/'skeletal-player/benchmark/vtuber'
        here.mkdir()
        shutil.copy2(HERE/'capture.mjs',here/'capture.mjs')
        # This commit has no optional performance hook. Identity leaves every input
        # to the archived renderer exactly as returned by its archived controller.
        (root/'skeletal-player/vtuber-motion.mjs').write_text('export const composeVtuberFrame=frame=>frame;\n')
        out=root/'cached'
        subprocess.run(['node',str(here/'capture.mjs'),'--demoOnly','--tapes',str(tapes.resolve()),
                        '--out',str(out)],check=True)
        prior=json.loads((out/'manifest.json').read_bytes())
        current=json.loads((cache/'manifest.json').read_bytes())
        a=prior['show']['off'];b=current['show']['off']
        if a['eventsSha256']!=b['eventsSha256'] or len(a['frames'])!=len(b['frames']):
            raise ValueError('Temporal or input alignment failed')
        bad=[]; joint_bad=[]
        for i,(x,y) in enumerate(zip(a['frames'],b['frames'])):
            if x['tMs']!=y['tMs']:raise ValueError('Timestamp mismatch')
            if x['rgbaSha256']!=y['rgbaSha256']:bad.append(i)
            if x['skull']!=y['skull']:joint_bad.append(i)
        return {'sourceGit':BASELINE,'sameGestureSha256':a['eventsSha256'],
                'framesCompared':len(a['frames']),'rgbaDifferentFrames':bad,'skullDifferentFrames':joint_bad,
                'legacySourcesSha256':prior['sourcesSha256']}


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__);cli.add_argument('cache',type=Path);cli.add_argument('tapes',type=Path)
    args=cli.parse_args();(HERE/'off-equivalence.json').write_text(json.dumps(run(args.cache,args.tapes),indent=2)+'\n')
