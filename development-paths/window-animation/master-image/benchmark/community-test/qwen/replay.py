"""Run the two public PNG inputs on an explicit free Gradio deployment of the recorded workflow."""
import argparse
import hashlib
import io
import json
import uuid
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin

import requests
from PIL import Image

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parents[3]
INPUTS = [
    ('examples/apricot/reference.png', 'b1046e87de43667f1fefa2b0b9b33c1d795d527084949f97f03b82fc2461ceb0'),
    ('master-image/pose-guide.png', '2b05a14c18312cb4098b1c066fd77730244360caf9cf509a554a9bc2c9635b71'),
]
RECIPES = {
    'anypose': ('linoyts/Qwen-Image-Edit-2511-AnyPose', 1.0, 4),
    'anypose-fork': ('abidlabs/Qwen-Image-Edit-2511-AnyPose', 1.0, 4),
    'qwen2509': ('Qwen/Qwen-Image-Edit-2509', 4.0, 40),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def utc():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def run(args, receipt):
    space, cfg, steps = RECIPES[args.recipe]
    hub = requests.get('https://huggingface.co/api/spaces/'+space, timeout=35)
    hub.raise_for_status()
    meta = hub.json()
    host = meta['host']
    revision = meta.get('runtime', {}).get('sha') or meta['sha']
    receipt.update(space=space, spaceRevision=revision, host=host)
    prompt = (HERE/'prompt.txt').read_text().strip()
    receipt.update(promptSHA256=digest(prompt.encode()), rewritePrompt=False, randomizeSeed=False,
                   cfg=cfg, steps=steps, width=1152, height=960)
    conf = requests.get(host+'/config', timeout=45)
    conf.raise_for_status()
    config = conf.json()
    fn = next(d['id'] for d in config['dependencies'] if d.get('api_name') == 'infer')
    endpoint = host + config.get('api_prefix', '/gradio_api')
    with ExitStack() as stack:
        uploads = []
        for name, expected in INPUTS:
            path = ASSETS/name
            if digest(path.read_bytes()) != expected:
                raise ValueError('Input digest mismatch: '+name)
            uploads.append(('files', (path.name, stack.enter_context(path.open('rb')), 'image/png')))
        upload = requests.post(endpoint+'/upload', files=uploads, timeout=90)
        upload.raise_for_status()
    remote = upload.json()
    if len(remote) != 2:
        raise ValueError('Expected two uploaded PNGs')
    images = [dict(path=name, orig_name=Path(original).name, meta={'_type':'gradio.FileData'})
              for name,(original,_) in zip(remote,INPUTS)]
    inputs = images if args.recipe.startswith('anypose') else [[{'image':img} for img in images]]
    data = [*inputs, prompt, args.seed, False, cfg, steps, 960, 1152, False]
    sid = uuid.uuid4().hex
    queued = requests.post(endpoint+'/queue/join', json={'data':data, 'event_data':None,
        'fn_index':fn, 'trigger_id':None, 'session_hash':sid}, timeout=40)
    queued.raise_for_status()
    event = queued.json()['event_id']
    receipt.update(eventId=event, gradioVersion=config['version'])
    print('queued',args.recipe,args.seed,event,flush=True)
    with requests.get(endpoint+'/queue/data', params={'session_hash':sid},
                      stream=True, timeout=(30,300)) as stream:
        stream.raise_for_status()
        for line in stream.iter_lines(decode_unicode=True,chunk_size=1):
            if not line.startswith('data: '):
                continue
            result = json.loads(line[6:])
            if result.get('event_id') != event:
                continue
            message = result['msg']
            if message == 'log':
                log = result.get('log','')
                receipt.setdefault('logs',[]).append(log)
                print(log[:200],flush=True)
            if message != 'process_completed':
                continue
            output = result['output']
            if not result['success']:
                receipt['providerError'] = output
                return False
            gallery, returned_seed, *_ = output['data']
            if returned_seed != args.seed or len(gallery) != 1:
                raise ValueError('Unexpected seed or image count')
            file = gallery[0]['image']
            url = file.get('url') or endpoint+'/file='+file['path']
            response = requests.get(urljoin(host,url),timeout=120)
            response.raise_for_status()
            with Image.open(io.BytesIO(response.content)) as image:
                image.load()
                if image.size != (1152,960):
                    raise ValueError('Unexpected canvas size: '+str(image.size))
                ext = image.format.lower()
            fingerprint = digest(response.content)
            if fingerprint in [h for _,h in INPUTS]:
                raise ValueError('Provider returned an input image unchanged')
            name = f'{args.recipe}-{args.seed}.{ext}'
            (args.output/name).write_bytes(response.content)
            receipt.update(returnedSeed=returned_seed, image=name, sha256=fingerprint, mediaType=response.headers.get('Content-Type'))
            return True
    raise ValueError('No completion receipt')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('recipe', choices=RECIPES)
    parser.add_argument('seed', type=int)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    path = args.output/f'{args.recipe}-{args.seed}.json'
    if path.exists():
        parser.error('Choose a fresh directory for the replay')
    receipt = {'startedUTC':utc(), 'recipe':args.recipe, 'seed':args.seed,
               'inputs':[{'file':name,'sha256':expected} for name,expected in INPUTS]}
    try:
        receipt['generated'] = run(args,receipt)
    except (requests.RequestException, ValueError, KeyError, StopIteration) as error:
        receipt.update(generated=False, error=str(error))
    receipt['finishedUTC'] = utc()
    path.write_text(json.dumps(receipt,indent=2,ensure_ascii=False)+'\n')
    print(json.dumps(receipt,indent=2,ensure_ascii=False),flush=True)
    raise SystemExit(0 if receipt['generated'] else 1)
