import sys, pathlib, pydicom

case = pathlib.Path(sys.argv[1])
cts = []
for p in (case / 'ct').iterdir():
    try:
        ds = pydicom.dcmread(p, stop_before_pixels=True)
    except Exception:
        continue
    if hasattr(ds, 'ImagePositionPatient'):
        cts.append(ds)
cts.sort(key=lambda d: float(d.ImagePositionPatient[2]))
zs = [float(d.ImagePositionPatient[2]) for d in cts]
print(f"CT: {len(cts)} slices, z {zs[0]} to {zs[-1]}, distinct spacings: {sorted({round(b - a, 3) for a, b in zip(zs, zs[1:])})}")
print("CT series:", cts[0].SeriesInstanceUID)
print("CT frame of reference:", cts[0].FrameOfReferenceUID)
print("CT size:", cts[0].Rows, "x", cts[0].Columns, "| pixel spacing:", list(cts[0].PixelSpacing))
print("CT orientation:", [round(float(x), 3) for x in cts[0].ImageOrientationPatient])

seg = pydicom.dcmread(next((case / 'seg').iterdir()))
ref = seg.ReferencedSeriesSequence[0].SeriesInstanceUID if 'ReferencedSeriesSequence' in seg else None
print("\nSEG references series:", ref, "| matches CT:", ref == cts[0].SeriesInstanceUID)
print("SEG frame of reference:", seg.FrameOfReferenceUID)
print("SEG size:", seg.Rows, "x", seg.Columns, "| frames:", seg.NumberOfFrames)
segz = [float(f.PlanePositionSequence[0].ImagePositionPatient[2]) for f in seg.PerFrameFunctionalGroupsSequence]
off = [min(abs(z - c) for c in zs) for z in segz]
print(f"SEG frame z: {min(segz)} to {max(segz)} | worst distance to nearest CT slice: {max(off):.3f} mm")

# Do the SEG's per-frame references point at real CT slices?
ct_sops = {str(d.SOPInstanceUID) for d in cts}
refs = []
for f in seg.PerFrameFunctionalGroupsSequence:
    try:
        refs.append(str(f.DerivationImageSequence[0].SourceImageSequence[0].ReferencedSOPInstanceUID))
    except Exception:
        refs.append(None)
print(f"\nSEG frames with a referenced SOP UID: {sum(r is not None for r in refs)} of {len(refs)}")
print(f"...of which match a CT slice: {sum(r in ct_sops for r in refs if r)}")
