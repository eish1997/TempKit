import json,sys,math
from pathlib import Path
from PIL import Image,ImageChops
root=Path(sys.argv[1]);results=[]
for r in json.loads((root/'paint-result.json').read_text()):
 a=Image.open(root/(r['name']+'-before.png')).convert('RGB');b=Image.open(root/(r['name']+'-repaint.png')).convert('RGB');diff=ImageChops.difference(a,b)
 boxes=r.get('images',[r['image']]);outside=inside=details=0
 for y in range(50 if "--full-height" in sys.argv else 250,min(900,a.height)):
  for x in range(50,min(800,a.width)):
   if not max(diff.getpixel((x,y))):continue
   if any(v['left']+v['width']*.15<x<v['right']-v['width']*.15 and v['top']+v['height']*.3<y<v['bottom']-v['height']*.2 for v in boxes):details+=1
   if any(v['left']-3<=x<=v['right']+3 and v['top']-3<=y<=v['bottom']+3 for v in boxes):inside+=1
   else:outside+=1
 results.append({'case':r['name'],'residualPixelsOutsideImage':outside,'changedPixelsWithinImage':inside,'detailPixelsChangedAfterRepaint':details})
(root/'pixel-analysis.json').write_text(json.dumps(results,indent=2))
print(json.dumps(results))
if '--assert-clean' in sys.argv:assert all(r['residualPixelsOutsideImage']==0 for r in results), 'Stale raster outside current images'

if '--assert-sharp' in sys.argv:assert all(r['detailPixelsChangedAfterRepaint']==0 for r in results), 'Image detail differs from full repaint reference'
