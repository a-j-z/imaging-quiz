import sys, json, pathlib, pydicom

case = pathlib.Path(sys.argv[1])

# CT slices, sorted by z position
items = []
for p in (case / 'ct').iterdir():
    if not p.is_file():
        continue
    try:
        ds = pydicom.dcmread(p, stop_before_pixels=True)
    except Exception:
        continue
    if getattr(ds, 'Modality', '') in ('CT', 'MR') and hasattr(ds, 'ImagePositionPatient'):
        items.append((float(ds.ImagePositionPatient[2]), f'ct/{p.name}'))
items.sort()
manifest = {'files': [name for _, name in items]}

# Optional segmentation objects (one file each)
for kind in ('seg', 'rtstruct'):
    d = case / kind
    if d.exists():
        found = sorted(f.name for f in d.iterdir() if f.is_file())
        if found:
            manifest[kind] = f'{kind}/{found[0]}'
            if kind == 'seg':
                seg = pydicom.dcmread(d / found[0], stop_before_pixels=True)
                manifest['segments'] = [
                    {'number': int(s.SegmentNumber), 'label': str(s.SegmentLabel)}
                    for s in seg.SegmentSequence
                ]

(case / 'manifest.json').write_text(json.dumps(manifest, indent=2))
print(f"{len(items)} CT slices; segments: {[s['label'] for s in manifest.get('segments', [])]}")