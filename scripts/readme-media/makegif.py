"""Frames (frames.json from cdp.mjs record) -> an optimised GIF with real timing.
usage: python makegif.py <frames dir> <out.gif> [--width W] [--crop x,y,w,h] [--skip-ms N] [--hold-last MS] [--fps-cap F]"""
import json, sys, os, argparse
from PIL import Image, ImageChops

ap = argparse.ArgumentParser()
ap.add_argument('dir'); ap.add_argument('out')
ap.add_argument('--width', type=int, default=0)
ap.add_argument('--crop', default='')
ap.add_argument('--start-ms', type=int, default=0)
ap.add_argument('--end-ms', type=int, default=0)
ap.add_argument('--hold-last', type=int, default=2500)
ap.add_argument('--min-ms', type=int, default=60, help='frames closer than this are merged')
ap.add_argument('--colors', type=int, default=256)
ap.add_argument('--clip-colors', type=int, default=64, help='colours of the frames splice.py laid in (they get their own palette)')
a = ap.parse_args()

frames = json.load(open(os.path.join(a.dir, 'frames.json')))
t0 = frames[0]['t']
frames = [f for f in frames if f['t'] - t0 >= a.start_ms and (not a.end_ms or f['t'] - t0 <= a.end_ms)]
crop = tuple(int(v) for v in a.crop.split(',')) if a.crop else None

def load(f):
    im = Image.open(f['file']).convert('RGB')
    if crop:
        x, y, w, h = crop
        im = im.crop((x, y, x + w, y + h))
    if a.width and im.width != a.width:
        im = im.resize((a.width, round(im.height * a.width / im.width)), Image.LANCZOS)
    return im

imgs, times, clips = [], [], []
for f in frames:
    im = load(f)
    if imgs and (f['t'] - times[-1] < a.min_ms or not ImageChops.difference(im, imgs[-1]).getbbox()):
        continue  # same picture as before, or too soon: the earlier frame simply lasts longer
    imgs.append(im); times.append(f['t']); clips.append(bool(f.get('clip')))
durs = [max(20, times[i + 1] - times[i]) for i in range(len(times) - 1)] + [a.hold_last]

# one palette for the recorded frames and one for a laid-in clip, each from a sample laid side by side
def palette(group, colors):
    sample = group[:: max(1, len(group) // 12)]
    sheet = Image.new('RGB', (sample[0].width, sample[0].height * len(sample)))
    for i, im in enumerate(sample): sheet.paste(im, (0, i * im.height))
    return sheet.quantize(colors=colors, method=Image.Quantize.MEDIANCUT)
pal = palette([im for im, c in zip(imgs, clips) if not c], a.colors)
clip_pal = palette([im for im, c in zip(imgs, clips) if c], a.clip_colors) if any(clips) else None
q = [im.quantize(palette=clip_pal if c else pal, dither=Image.Dither.NONE) for im, c in zip(imgs, clips)]
q[0].save(a.out, save_all=True, append_images=q[1:], duration=durs, loop=0, optimize=True, disposal=1)
print(f'{a.out}: {len(q)} frames, {sum(durs)/1000:.1f} s, {os.path.getsize(a.out)/1e6:.2f} MB, {q[0].width}x{q[0].height}')
