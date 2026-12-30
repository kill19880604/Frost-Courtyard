"""Draft for independent review; inert extraction of four pinned Gyan archive members.
Do not execute vendor binaries or use an expanded Low candidate. Not an approval.
Expected placement: protected BuildInputs mirror Cache/F8-Pinned-Media-1229/.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import stat
import zipfile

ROOT = Path(__file__).resolve().parents[1]
S = ROOT / "tools/stage-media-host-components.py"
spec = importlib.util.spec_from_file_location("approved_first_party_component_stager", S)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def stage(archive, out):
    lock = json.loads((ROOT / "deployment/release-inputs/external-runtime-sources.lock.json").read_text("utf-8"))
    rec = next(row for row in lock["components"] if row["id"] == "ffmpeg-windows-gyan-9.1-essentials")
    if rec["sha256"] != "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd" or rec["bytes"] != 119467219:
        raise ValueError("unexpected exact publisher archive")
    expected = {r["name"]:r for r in rec["members"]}
    approved = {
        "ffmpeg-9.1-essentials_build/bin/ffmpeg.exe":"ffmpeg.exe",
        "ffmpeg-9.1-essentials_build/bin/ffprobe.exe":"ffprobe.exe",
        "ffmpeg-9.1-essentials_build/LICENSE":"LICENSE",
        "ffmpeg-9.1-essentials_build/README.txt":"README.txt",
    }
    if set(expected) != set(approved.values()):
        raise ValueError("unexpected approved media population")
    with mod.checked_archive(archive, rec) as f, zipfile.ZipFile(f) as z:
        entries = z.infolist()
        if len(entries) > 10_000 or sum(m.file_size for m in entries) > 512 * 1024**2:
            raise ValueError("archive exceeds approved extraction bounds")
        names = set()
        selected = {}
        for i in entries:
            name = mod.clean(i.filename.rstrip("/"))
            key = name.casefold()
            kind = stat.S_IFMT(i.external_attr >> 16)
            if key in names or i.flag_bits & 1 or kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError("duplicate, encrypted or nonordinary media member")
            names.add(key)
            if name not in approved:
                continue
            if i.is_dir():
                raise ValueError("selected media member is not ordinary file")
            want = expected[approved[name]]
            if i.file_size != want["bytes"]:
                raise ValueError("selected media length differs from fixed source")
            with z.open(i) as content:
                if mod.hash_stream(content) != want["sha256"]:
                    raise ValueError("selected media hash differs from fixed source")
            selected[name] = i
        if set(selected) != set(approved):
            raise ValueError("missing selected reviewed media member")
        add, finish = mod.make_stager(out)
        for name, i in selected.items():
            leaf = approved[name]
            with z.open(i) as source:
                add("engines/media/" + leaf, i.file_size, source, "ffmpeg-gyan")
        receipt = finish({
            "schema": 1, "kind": "ffmpeg-raw-static-projection",
            "archiveSha256":rec["sha256"], "archiveBytes":rec["bytes"],
            "expectedMembers":expected, "roots":["engines/media"],
            "approved":False, "requiresIndependentUnsignedVendorApproval":True,
        })
    for leaf, want in expected.items():
        got = receipt["files"]["engines/media/" + leaf]
        if got["bytes"] != want["bytes"] or got["sha256"] != want["sha256"]:
            raise ValueError("materialized receipt differs")
    return receipt

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive", type=Path)
    p.add_argument("fresh_destination", type=Path)
    args = p.parse_args()
    receipt = stage(args.archive, args.fresh_destination)
    print(json.dumps({k:receipt[k] for k in ("kind","fileCount","logicalBytes","approved","executed","enabled")}))

