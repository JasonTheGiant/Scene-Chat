"""contact sheet: python sheet.py <frames dir> <out.png> [n]"""
import json, sys, os
from PIL import Image, ImageDraw
d, out = sys.argv[1], sys.argv[2]; n = int(sys.argv[3]) if len(sys.argv) > 3 else 12
fr = json.load(open(os.path.join(d, 'frames.json'))); t0 = fr[0]['t']
pick = [fr[round(i * (len(fr) - 1) / (n - 1))] for i in range(n)]
ims = [Image.open(f['file']).convert('RGB') for f in pick]
w = 640; h = round(ims[0].height * w / ims[0].width); cols = 3; rows = (n + cols - 1) // cols
S = Image.new('RGB', (w * cols, (h + 18) * rows), 'white'); D = ImageDraw.Draw(S)
for i, (im, f) in enumerate(zip(ims, pick)):
    x, y = (i % cols) * w, (i // cols) * (h + 18)
    S.paste(im.resize((w, h)), (x, y + 18)); D.text((x + 4, y + 3), f"{(f['t']-t0)/1000:.1f}s", fill='black')
S.save(out)
