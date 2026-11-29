"""Measure registered local-model outputs using the same static benchmark as the prompt pilot."""
import argparse
import hashlib
import json
import sys
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parents[1]))
from layout import measure, register


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('results',type=Path,help='Directory from replay.py')
    parser.add_argument('--chin-picks',type=Path,help='Optional operator-selected chin pixels, keyed by native SHA-256')
    args=parser.parse_args()
    record=json.loads((args.results/'run.json').read_text())
    picks=json.loads(args.chin_picks.read_text()) if args.chin_picks else {}
    rows=[]
    with tempfile.TemporaryDirectory() as scratch:
        target=Path(scratch)/'registered.png'
        for attempt in record['attempts']:
            native=args.results/attempt['file']
            if hashlib.sha256(native.read_bytes()).hexdigest()!=attempt['sha256']:
                raise ValueError('Source hash mismatch: '+native.name)
            register(native,target)
            values=measure(target)
            with Image.open(target) as image:
                corners=[image.getpixel(xy)[:3] for xy in [(0,0),(569,0)]]
            if attempt['sha256'] in picks:
                x,y=picks[attempt['sha256']]
                if not (0<=x<570 and 0<=y<475):
                    raise ValueError('Chin annotation out of bounds')
                values['operatorChinXY']=[x,y]
                values['gapToSillLeftRightPx']=[edge-y if edge is not None else None for edge in values['railYLeftRight']]
            rows.append({'seed':attempt['seed'],'sourceSHA256':attempt['sha256'],
                         'registeredSHA256':hashlib.sha256(target.read_bytes()).hexdigest(),
                         'registeredTopCornerRGB':corners,**values})
    print(json.dumps({'canvas':[570,475],'samples':rows},indent=2))


if __name__=='__main__':
    main()
