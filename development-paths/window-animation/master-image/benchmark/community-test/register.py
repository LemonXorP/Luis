"""Register the native outputs for this preregistered single-character A/B run."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
BENCH = HERE.parent
sys.path.insert(0, str(BENCH))
from layout import register, inspect_run


def save(name, value):
    (HERE / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def receipt(relative_path, expected=None):
    digest = hashlib.sha256((HERE / relative_path).read_bytes()).hexdigest()
    if expected and digest != expected:
        raise ValueError(f"Input differs from design.json: {relative_path}")
    return {"path": relative_path, "sha256": digest}


def main():
    design = json.loads((HERE / 'design.json').read_text())
    previous = json.loads((BENCH / 'pilot/run.json').read_text())
    case = previous['cases'][0]
    case['reference'] = receipt(case['reference']['path'], design['referenceSHA256'])
    case['prompts'] = {arm: receipt(design[arm]['source'], design[arm]['sha256']) for arm in ('A', 'B')}
    guide = receipt(previous['guide']['path'], design['guideSHA256'])
    attempts = []
    for slot in design['order']:
        name = slot.lower()
        native = 'native/' + name + '.png'
        frame = 'frames/' + name + '.png'
        with Image.open(HERE / native) as image:
            if image.format != 'PNG' or getattr(image, 'n_frames', 1) != 1:
                raise ValueError(f"Expected native single-frame PNG: {native}")
        register(HERE / native, HERE / frame)
        attempts.append({'caseId': case['id'], 'arm': slot[0], 'repeat': int(slot[1:]),
                         'state': 'generated', 'raw': receipt(native), 'image': receipt(frame)})
    manifest = {'schema': previous['schema'], 'protocol': 'community-anchor/apricot-v1',
                'guide': guide, 'generator': previous['generator'], 'repeats': design['repeatsPerArm'],
                'cases': [case], 'attempts': attempts}
    save('run.json', manifest)
    save('layout-results.json', inspect_run(HERE / 'run.json'))


def correction():
    # A second A/B run reuses the B assets and adds only two freshly generated C images.
    folder = HERE / 'correction'
    design = json.loads((folder / 'design.json').read_text())
    base = json.loads((HERE / 'run.json').read_text())

    def from_parent(item):
        return dict(item, path='../' + item['path'])

    base['protocol'] = 'community-anchor/apricot-chin-correction-v1'
    base['guide'] = from_parent(base['guide'])
    case = base['cases'][0]
    case['reference'] = from_parent(case['reference'])
    case['prompts'] = {'A': from_parent(case['prompts']['B']),
                       'B': from_parent(receipt('prompts/character-anchor-close.txt', design['promptSHA256']))}
    reused = [dict(row, arm='A', image=from_parent(row['image']), raw=from_parent(row['raw']))
              for row in base['attempts'] if row['arm'] == 'B']
    fresh = []
    for name in design['plannedNewOutputs']:
        raw = 'native/' + name + '.png'
        frame = 'frames/' + name + '.png'
        register(HERE / raw, HERE / frame)
        fresh.append({'caseId': case['id'], 'arm': 'B', 'repeat': int(name[1:]), 'state': 'generated',
                      'raw': from_parent(receipt(raw)), 'image': from_parent(receipt(frame))})
    base['attempts'] = reused + fresh
    save('correction/run.json', base)
    save('correction/layout-results.json', inspect_run(folder / 'run.json'))


def delivery():
    # Ballots for handoff must bind the bytes the layering artist actually receives.
    run = json.loads((HERE / 'correction/run.json').read_text())
    fit = json.loads((HERE / 'fit-results.json').read_text())
    by_frame = {r['source']: r for r in fit['cases']}
    run['protocol'] = 'community-anchor/apricot-registered-handoff-v1'
    run['generator']['settings']['postprocessing'] = 'Isotropic framing trial recorded in ../fit-results.json'
    for row in run['attempts']:
        source = row['image']['path'].removeprefix('../')
        item = by_frame[source]
        if item['status'] not in ('framing-repaired', 'already-in-band'):
            raise ValueError('Cannot hand off ' + source + ': ' + item['status'])
        completed = receipt(item['output'], item['outputSHA256'])
        row['image'] = dict(completed, path='../' + completed['path'])
        del row['raw']
    (HERE/'delivery').mkdir(exist_ok=True)
    save('delivery/run.json', run)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--correction', action='store_true', help='bind follow-up C and reuse the two B candidates')
    mode.add_argument('--delivery', action='store_true', help='bind blind review to the final fitted bytes')
    args = parser.parse_args()
    if args.delivery:
        delivery()
    elif args.correction:
        correction()
    else:
        main()
