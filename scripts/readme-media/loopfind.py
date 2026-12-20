"""Find a seamless loop: python loopfind.py <frames dir> <min start s> <max start s> <min len s> <max len s>
prints start_ms end_ms and the difference (lower is better)."""
import json, os, sys
import numpy as np
from PIL import Image
d = sys.argv[1]; s0, s1, l0, l1 = (float(v) * 1000 for v in sys.argv[2:6])
fr = json.load(open(os.path.join(d, 'frames.json'))); t0 = fr[0]['t']
small = {}
def img(i):
    if i not in small: small[i] = np.asarray(Image.open(fr[i]['file']).convert('L').resize((270, 120)), dtype=np.int16)
    return small[i]
best = None
for i, a in enumerate(fr):
    ta = a['t'] - t0
    if not (s0 <= ta <= s1): continue
    for j, b in enumerate(fr):
        tb = b['t'] - t0
        if not (ta + l0 <= tb <= ta + l1): continue
        diff = np.abs(img(i) - img(j)).mean()
        if best is None or diff < best[2]: best = (ta, tb, diff)
print(int(best[0]), int(best[1]), round(float(best[2]), 3))
