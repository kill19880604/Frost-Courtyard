"""Measure a caller-specified installation's top-level folders without opening any user file.
Never traverses reparse points or deletes files. Private names are not written in the receipt.
Windows NTFS logical and unique allocated sizes; shared file ID attributed once in explicit order.
"""
import os,sys,json,ctypes,shutil,datetime
from pathlib import Path
from collections import Counter
from ctypes import wintypes
def metadata_summary(root):
    root=Path(root).resolve(strict=True)
    if os.name!="nt": raise RuntimeError("This receipt requires Windows FileStandardInfo.AllocationSize")
    k=ctypes.WinDLL("kernel32",use_last_error=True)
    class Standard(ctypes.Structure):_fields_=[("allocated",ctypes.c_longlong),("end",ctypes.c_longlong),("links",wintypes.DWORD),("deletePending",ctypes.c_ubyte),("directory",ctypes.c_ubyte)]
    k.CreateFileW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,ctypes.c_void_p,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE];k.CreateFileW.restype=wintypes.HANDLE
    k.GetFileInformationByHandleEx.argtypes=[wintypes.HANDLE,ctypes.c_int,ctypes.c_void_p,wintypes.DWORD];k.GetFileInformationByHandleEx.restype=wintypes.BOOL
    k.CloseHandle.argtypes=[wintypes.HANDLE]
    def allocated(p):
        name=os.path.abspath(p)
        if not name.startswith("\\\\?\\"):name="\\\\?\\"+name
        # Zero data-access rights, OPEN_EXISTING, fully shared. We read only the exact NTFS file allocation metadata.
        h=k.CreateFileW(name,0,7,None,3,0x00200000,None)
        if h==ctypes.c_void_p(-1).value:raise OSError(ctypes.get_last_error())
        try:
            st=Standard()
            if not k.GetFileInformationByHandleEx(h,1,ctypes.byref(st),ctypes.sizeof(st)):raise OSError(ctypes.get_last_error())
            return st.allocated
        finally:k.CloseHandle(h)
    # Authoritative data gets attribution before aliases/backups. Per-directory logical lengths may include separate hard links.
    names=["Data","Models","Library","Source","Runtime","Engines","Extensions","App","Docs","Logs","Cache"]
    entries={x.name:x for x in os.scandir(root)}
    names.extend(sorted(x for x in entries if x not in names))
    seen=set();rows={};start=datetime.datetime.now(datetime.timezone.utc).isoformat()
    for name in names:
        if name not in entries:continue
        c=Counter(); stack=[entries[name]]
        while stack:
            ent=stack.pop()
            try:
                info=ent.stat(follow_symlinks=False)
                if info.st_file_attributes&0x400:
                    c["reparseSkipped"]+=1;continue
                if ent.is_dir(follow_symlinks=False):
                    c["ordinaryDirectories"]+=1
                    with os.scandir(ent.path) as children:stack.extend(children)
                    continue
                c["fileEntries"]+=1;c["logicalBytes"]+=info.st_size
                # scandir caches Windows metadata with unset inode; explicit os.stat returns file ID.
                if info.st_ino==0:info=os.stat(ent.path,follow_symlinks=False)
                identity=(info.st_dev,info.st_ino)
                if not info.st_ino: raise ValueError("file id missing")
                if identity in seen:c["sharedFileEntries"]+=1;continue
                n=allocated(ent.path);seen.add(identity);c["uniqueFiles"]+=1;c["uniqueLogicalBytes"]+=info.st_size;c["uniqueAllocatedBytes"]+=n
            except (OSError,ValueError):c["inaccessibleOrChanged"]+=1
        rows[name]=dict(c)
    return {"schema":1,"root":str(root),"started":start,"finished":datetime.datetime.now(datetime.timezone.utc).isoformat(),"rows":rows,"uniqueAllocatedBytes":sum(r.get("uniqueAllocatedBytes",0) for r in rows.values()),"volumeFreeAtFinish":shutil.disk_usage(root).free,"scope":"ordinary file streams only; no reparse traversal or private file contents. NTFS FileStandardInfo.AllocationSize excludes directory metadata and ADS; changing caches may move. Root-authoritative files assigned once across hard links. A candidate size is not a promise of reclaimed bytes."}
if __name__=="__main__":
    print(json.dumps(metadata_summary(sys.argv[1]),ensure_ascii=True,indent=2))