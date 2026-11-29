"""Export bottom-to-top PNG artwork, then verify the bytes read back from the PSD."""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops
from psd_tools import PSDImage
from psd_tools.constants import ChannelID, Compression
from psd_tools.psd import PSD
from psd_tools.psd.header import FileHeader
from psd_tools.psd.image_data import ImageData
from psd_tools.psd.layer_and_mask import (
    ChannelData, ChannelDataList, ChannelImageData, ChannelInfo, LayerAndMaskInformation,
    LayerInfo, LayerRecord, LayerRecords,
)


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(manifest_path, output):
    manifest = json.loads(manifest_path.read_text())
    root = manifest_path.parent
    original = root / manifest['source']
    if sha256(original) != manifest['sourceSHA256']:
        raise ValueError('Static master hash does not match the approved layer manifest')
    idle = Image.open(original).convert('RGBA')
    doc = PSDImage.open(output)
    layers = manifest['layers']
    if doc.size != idle.size or [p.name for p in doc] != [v['id'] for v in layers]:
        raise ValueError('Canvas size or layer order changed')
    composite = Image.new('RGBA', doc.size)
    for layer, row in zip(doc, layers):
        raw = layer.topil().convert('RGBA')
        source = Image.open(root / row['file']).convert('RGBA')
        if layer.offset != (0, 0) or raw.size != doc.size or source.tobytes() != raw.tobytes():
            raise ValueError('Layer RGBA changed: ' + layer.name)
        composite.alpha_composite(raw)
    delta = ImageChops.difference(composite, idle)
    if delta.getbbox(alpha_only=False):
        raise ValueError('Recompiled PSD layers differ from the approved idle')
    # The preview is encoded independently from the per-layer RGBA planes.
    preview = doc.topil().convert('RGBA')
    preview_delta = ImageChops.difference(preview, idle)
    if preview_delta.getbbox(alpha_only=False):
        raise ValueError('Embedded merged preview differs from approved idle')
    return dict(layerCount=len(layers), canvas=list(doc.size), changedPixels=0,
                previewChangedPixels=0, sourceSHA256=sha256(original), psdSHA256=sha256(output))


def export(manifest_path, output):
    manifest = json.loads(manifest_path.read_text())
    width, height = manifest['canvas']['width'], manifest['canvas']['height']
    header = FileHeader(width=width, height=height, channels=3)
    records, planes = LayerRecords(), ChannelImageData()
    composite = Image.new('RGBA', (width, height))
    for row in manifest['layers']:
        with Image.open(manifest_path.parent / row['file']) as layer:
            rgba = layer.convert('RGBA')
        if rgba.size != composite.size:
            raise ValueError('Source layer size differs from canvas: ' + row['id'])
        composite.alpha_composite(rgba)
        record = LayerRecord(name=row['id'], right=width, bottom=height)
        channels = ChannelDataList()
        for channel_id, channel in zip((0, 1, 2, -1), rgba.split()):
            encoded = ChannelData(Compression.RLE)
            encoded.set_data(channel.tobytes(), width, height, 8)
            channels.append(encoded)
            record.channel_info.append(ChannelInfo(ChannelID(channel_id), 2 + len(encoded.data)))
        records.append(record)
        planes.append(channels)
    if composite.getchannel('A').getextrema() != (255, 255):
        raise ValueError('The current window master requires an opaque merged canvas')
    merged = ImageData(compression=Compression.RLE)
    merged.set_data([channel.tobytes() for channel in composite.convert('RGB').split()], header)
    document = PSD(header=header, image_data=merged, layer_and_mask_information=LayerAndMaskInformation(
        layer_info=LayerInfo(layer_count=len(records), layer_records=records, channel_image_data=planes)
    ))
    with TemporaryDirectory(dir=output.parent) as tmp:
        candidate = Path(tmp) / 'candidate.psd'
        with candidate.open('wb') as stream:
            document.write(stream)
        report = verify(manifest_path, candidate)
        candidate.replace(output)
        return report


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('manifest', type=Path)
    cli.add_argument('output', type=Path)
    cli.add_argument('--verify-only', action='store_true')
    args = cli.parse_args()
    print(json.dumps((verify if args.verify_only else export)(args.manifest, args.output), indent=2))
