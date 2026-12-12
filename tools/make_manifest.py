"""
Build manifest.json for one case folder, and split the SEG into small per-segment files.

Folder layout (input):   <case>/ct/*.dcm   <case>/seg/<one SEG file>   [<case>/rtstruct/...]
Creates:                 <case>/manifest.json   <case>/segs/segment_<n>.dcm   (one tiny SEG per segment)

Usage:  python tools/make_manifest.py path/to/case_folder
Needs:  pip install pydicom numpy
"""
import sys, json, pathlib
import numpy as np
import pydicom
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

case = pathlib.Path(sys.argv[1])

# ---- CT slices, sorted by z position ----
items = []
for p in (case / 'ct').iterdir():
    if not p.is_file():
        continue
    try:
        ds = pydicom.dcmread(p, stop_before_pixels=True)
    except Exception:
        continue
    if getattr(ds, 'Modality', '') in ('CT', 'MR') and hasattr(ds, 'ImagePositionPatient'):
        items.append((float(ds.ImagePositionPatient[2]), f'ct/{p.name}', ds))
items.sort(key=lambda t: t[0])
manifest = {'files': [name for _, name, _ in items]}

# ---- slice geometry, so the website can build the 3D view before any slice has downloaded ----
def first_val(v, default=None):
    if v is None:
        return default
    try:
        return float(v[0]) if hasattr(v, '__len__') and not isinstance(v, str) else float(v)
    except Exception:
        return default

first = items[0][2]
uniform = all(
    d.Rows == first.Rows and d.Columns == first.Columns
    and [round(float(x), 4) for x in d.ImageOrientationPatient] == [round(float(x), 4) for x in first.ImageOrientationPatient]
    and first_val(getattr(d, 'RescaleSlope', 1), 1.0) == first_val(getattr(first, 'RescaleSlope', 1), 1.0)
    and first_val(getattr(d, 'RescaleIntercept', 0), 0.0) == first_val(getattr(first, 'RescaleIntercept', 0), 0.0)
    for _, _, d in items
)
if uniform:
    manifest['meta'] = {
        'rows': int(first.Rows), 'columns': int(first.Columns),
        'iop': [float(x) for x in first.ImageOrientationPatient],
        'pixelSpacing': [float(x) for x in first.PixelSpacing],
        'sliceThickness': first_val(getattr(first, 'SliceThickness', None)),
        'samplesPerPixel': int(first.SamplesPerPixel), 'photometric': str(first.PhotometricInterpretation),
        'bitsAllocated': int(first.BitsAllocated), 'bitsStored': int(first.BitsStored),
        'highBit': int(first.HighBit), 'pixelRepresentation': int(first.PixelRepresentation),
        'rescaleSlope': first_val(getattr(first, 'RescaleSlope', 1), 1.0),
        'rescaleIntercept': first_val(getattr(first, 'RescaleIntercept', 0), 0.0),
        'windowCenter': first_val(getattr(first, 'WindowCenter', None)),
        'windowWidth': first_val(getattr(first, 'WindowWidth', None)),
        'modality': str(first.Modality), 'sopClassUID': str(first.SOPClassUID),
        'seriesUID': str(first.SeriesInstanceUID), 'studyUID': str(first.StudyInstanceUID),
        'frameOfReferenceUID': str(first.FrameOfReferenceUID),
        'ipp': [[float(x) for x in d.ImagePositionPatient] for _, _, d in items],
        'sop': [str(d.SOPInstanceUID) for _, _, d in items],
    }
else:
    print('WARNING: slices differ in size/orientation/rescale, so no geometry was written; the site will use the slow loading path.')

# ---- segmentation ----
def split_seg(seg_path, out_dir):
    """Write one small SEG per segment, keeping only frames that actually contain that segment."""
    ds = pydicom.dcmread(seg_path)
    if str(ds.SegmentationType) != 'BINARY':
        raise SystemExit(f'Only BINARY SEG files are supported (this one is {ds.SegmentationType}).')
    arr = ds.pixel_array                      # frames x rows x cols, values 0/1
    if arr.ndim == 2:
        arr = arr[None]
    frame_segment = [int(f.SegmentIdentificationSequence[0].ReferencedSegmentNumber)
                     for f in ds.PerFrameFunctionalGroupsSequence]
    has_data = arr.reshape(arr.shape[0], -1).any(axis=1)
    out_dir.mkdir(exist_ok=True)
    for old in out_dir.glob('segment_*.dcm'):
        old.unlink()
    result = []
    for item in ds.SegmentSequence:
        n = int(item.SegmentNumber)
        keep = [i for i, s in enumerate(frame_segment) if s == n and has_data[i]]
        entry = {'number': n, 'label': str(item.SegmentLabel), 'slices': len(keep)}
        if keep:
            new = pydicom.dcmread(seg_path)   # fresh copy so we never edit the original
            new.SegmentSequence = Sequence([s for s in new.SegmentSequence if int(s.SegmentNumber) == n])
            new.PerFrameFunctionalGroupsSequence = Sequence([new.PerFrameFunctionalGroupsSequence[i] for i in keep])
            new.NumberOfFrames = len(keep)
            new.SegmentsOverlap = 'NO'
            bits = np.packbits(arr[keep].astype(np.uint8).ravel(), bitorder='little').tobytes()
            new.PixelData = bits if len(bits) % 2 == 0 else bits + b'\x00'
            new.SOPInstanceUID = generate_uid()
            new.file_meta.MediaStorageSOPInstanceUID = new.SOPInstanceUID
            new.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
            new.is_little_endian, new.is_implicit_VR = True, False
            path = out_dir / f'segment_{n}.dcm'
            new.save_as(path)
            entry['file'] = f'segs/{path.name}'
            print(f"  segment {n} ({entry['label']}): {len(keep)} slices, {path.stat().st_size / 1024:.0f} KB")
        else:
            print(f"  segment {n} ({entry['label']}): EMPTY, skipped")
        result.append(entry)
    return result

seg_dir = case / 'seg'
found = sorted(f.name for f in seg_dir.iterdir() if f.is_file()) if seg_dir.exists() else []
if found:
    manifest['seg'] = f'seg/{found[0]}'      # original full file (the admin page still uses it)
    print(f'Splitting {found[0]} ...')
    manifest['segments'] = split_seg(seg_dir / found[0], case / 'segs')

rt_dir = case / 'rtstruct'
rt = sorted(f.name for f in rt_dir.iterdir() if f.is_file()) if rt_dir.exists() else []
if rt:
    manifest['rtstruct'] = f'rtstruct/{rt[0]}'

(case / 'manifest.json').write_text(json.dumps(manifest, indent=2))
print(f"{len(items)} CT slices written to manifest.json")