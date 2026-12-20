"""Lays a clip's own frames over the end of a recording, where the page showed that clip: headless
screenshots of a playing video come a few a second, the clip itself has every frame.
usage: python splice.py <frames dir> <clip.mp4> [--fps 8.4] [--blur 0.8]
Reads clip.json in the frames dir ({t: when it started playing, rect: [x, y, w, h] on the page}, written
by rec-headline.mjs), keeps the recording up to then, and from then on writes one frame per clip frame
taken (the last screenshot with the clip's frame laid in its place), marked "clip" so makegif.py gives
them a palette of their own. A light blur keeps a grainy clip from costing megabytes. Needs PyAV and Pillow."""
import json, os, sys, argparse
import av
from PIL import Image, ImageFilter

ap = argparse.ArgumentParser()
ap.add_argument('dir'); ap.add_argument('clip')
ap.add_argument('--fps', type=float, default=8.4)
ap.add_argument('--blur', type=float, default=0.8)
a = ap.parse_args()

frames = json.load(open(os.path.join(a.dir, 'frames.json')))
clip = json.load(open(os.path.join(a.dir, 'clip.json')))
x, y, w, h = clip['rect']
kept = [f for f in frames if f['t'] < clip['t']]
base = Image.open(frames[-1]['file']).convert('RGB')

c = av.open(a.clip)
s = c.streams.video[0]
rate = float(s.average_rate)
step = max(1, round(rate / a.fps))
out = []
for i, fr in enumerate(c.decode(s)):
    if i % step:
        continue
    im = base.copy()
    pic = fr.to_image().convert('RGB').resize((w, h), Image.LANCZOS)
    if a.blur: pic = pic.filter(ImageFilter.GaussianBlur(a.blur))
    im.paste(pic, (x, y))
    name = os.path.join(a.dir, f'clip{len(out):04d}.png')
    im.save(name)
    out.append({'file': name, 't': clip['t'] + round(i * 1000 / rate), 'clip': True})
json.dump(kept + out, open(os.path.join(a.dir, 'frames.json'), 'w'))
print(f'kept {len(kept)} recorded frames, laid {len(out)} clip frames at {rate / step:.1f} a second')
