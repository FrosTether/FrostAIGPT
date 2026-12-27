import hashlib, pathlib, subprocess, sys, tempfile, zipfile
ROOT=pathlib.Path(__file__).resolve().parents[1]
prefix="FrostLink.FrozenAI.XboxDev/"
with tempfile.TemporaryDirectory() as td, zipfile.ZipFile(ROOT/"frostlink-frozenai-xbox-dev-1.3.44.zip") as z:
    dest=pathlib.Path(td).resolve()
    for n in z.namelist():
        p=dest/n
        assert dest in p.resolve().parents
    z.extractall(dest)
    subprocess.run([sys.executable,str(ROOT/"scripts/apply-icelynxer-xbox.py"),str(dest/prefix),str(ROOT/"apps/icelynxer-xbox/IceLynxer.html")],check=True)
    changed={i.filename for i in z.infolist() if (dest/i.filename).read_bytes()!=z.read(i)}
    assert changed=={prefix+n for n in ("MainPage.xaml","MainPage.xaml.cs","FrostLink.XboxUWP.csproj")},changed
    for f in ("Web/deacon.html","Web/src/qoiner-core.mjs","FrozenAIFileWatcher.cs","Package.appxmanifest"):
        assert (dest/prefix/f).read_bytes()==z.read(prefix+f)
    assert hashlib.sha256((dest/prefix/"Web/icelynxer.html").read_bytes()).hexdigest()=="429bf23db4ef5b9fc33dba1bcd9592d12e8d98a118d502ffb8f32ea9bcbeddd7"
    cs=(dest/prefix/"MainPage.xaml.cs").read_text()
    assert "ExpectedFrostchainGenesis" not in cs and 'InvokeScriptAsync("icelynxerAcceptReport"' in cs
    assert 'InvokeScriptAsync("eval"' not in cs
    assert (dest/prefix/"NodeObserver.cs").exists()
print("PASS exact visual, isolated UWP overlay, preserve package and existing archive files")
