"""Generate independent FLUX.2 Klein edits with fixed images, a pinned quantized checkpoint and two seeds."""
import argparse
import hashlib
import importlib.metadata
import json
import platform
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image
from mflux.models.flux2.variants.edit.flux2_klein_edit import Flux2KleinEdit

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parents[3]
REPOSITORY = 'mlx-community/FLUX.2-Klein-4B-4bit'
REVISION = '1cebb9b45c21ece14a42615b16bf5fa4de9b56da'
INPUTS = [
    ('examples/apricot/reference.png', 'b1046e87de43667f1fefa2b0b9b33c1d795d527084949f97f03b82fc2461ceb0'),
    ('master-image/pose-guide.png', '2b05a14c18312cb4098b1c066fd77730244360caf9cf509a554a9bc2c9635b71'),
]


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file,'sha256').hexdigest()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model',type=Path,help='Local copy of the recorded community Q4 snapshot')
    parser.add_argument('output',type=Path,help='New directory for PNGs and receipt')
    parser.add_argument('--correction',action='store_true',help='Run the separately registered follow-up at seed 42101')
    args=parser.parse_args()
    if importlib.metadata.version('mflux')!='0.19.0':
        parser.error('This replay uses mflux 0.19.0')
    for item in json.loads((HERE/'weights.json').read_text()):
        file=args.model/item['path']
        if file.stat().st_size!=item['bytes'] or digest(file)!=item['sha256']:
            parser.error('Checkpoint file mismatch: '+item['path'])
    inputs=[]
    for name,expected in INPUTS:
        file=ASSETS/name
        if digest(file)!=expected:
            parser.error('Input changed: '+name)
        with Image.open(file) as image:
            inputs.append({'file':name,'sha256':expected,'width':image.width,'height':image.height})
    args.output.mkdir(parents=True,exist_ok=False)
    prompt_path=HERE/('correction/prompt.txt' if args.correction else 'prompt.txt')
    prompt=prompt_path.read_text().strip()
    t=time.monotonic()
    model=Flux2KleinEdit(model_path=str(args.model.resolve()))
    params={'width':960,'height':800,'num_inference_steps':4,'guidance':1.0,'scheduler':'flow_match_euler_discrete'}
    record={'model':'black-forest-labs/FLUX.2-klein-4B','quantizationRepository':REPOSITORY,'revision':REVISION,
            'promptFile':str(prompt_path.relative_to(HERE)), 'bits':4,'inputs':inputs,'promptSHA256':hashlib.sha256(prompt.encode()).hexdigest(),
            'utc':datetime.now(timezone.utc).isoformat(),'platform':platform.platform(),'python':sys.version.split()[0],
            'packageVersions':{name:importlib.metadata.version(name) for name in ['mflux','mlx','mlx-metal','transformers','torch','pillow']},
            'parameters':params,'loadSeconds':round(time.monotonic()-t,2),'attempts':[]}
    seeds=[42101] if args.correction else [42101,42102]
    for seed in seeds:
        t=time.monotonic()
        result=model.generate_image(seed=seed,prompt=prompt,image_paths=[str(ASSETS/name) for name,_ in INPUTS],**params)
        path=args.output/f'native-{seed}.png'
        result.image.save(path)
        with Image.open(path) as decoded:
            decoded.load()
            if decoded.size!=(params['width'],params['height']):
                raise ValueError('Wrong output size')
        record['attempts'].append({'seed':seed,'file':path.name,'sha256':digest(path),'seconds':round(time.monotonic()-t,2)})
        (args.output/'run.json').write_text(json.dumps(record,indent=2)+'\n')
        print(record['attempts'][-1],flush=True)
    if len(record['attempts'])==2 and record['attempts'][0]['sha256']==record['attempts'][1]['sha256']:
        raise ValueError('Identical bytes for both seeds')


if __name__=='__main__':
    main()
