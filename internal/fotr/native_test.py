import ctypes as c, subprocess, tempfile, pathlib
with tempfile.TemporaryDirectory() as tmp:
    lib=str(pathlib.Path(tmp)/'wave.so')
    subprocess.run(['cc','-std=c11','-Wall','-Wextra','-Werror','-shared','-fPIC','fotr_wave.c','-o',lib],check=True)
    wave=c.CDLL(lib)
    enc,dec=wave.fotr_wave_encode,wave.fotr_wave_decode
    for fn in [enc,dec]:
        fn.argtypes=[c.c_char_p,c.c_size_t,c.c_char_p,c.c_size_t]
        fn.restype=c.c_size_t
    for n in [16,255,256,8192]:
        data=bytes(i%256 for i in range(n))
        size=44+768*(n+7)
        js=subprocess.check_output(['node','--input-type=module','-e',f"""
          import {{sealWaveMessage}} from './fotr.mjs';
          process.stdout.write(Buffer.from(await sealWaveMessage({{seal:()=>Uint8Array.from({{length:{n}}},(_,i)=>i)}})));
        """])
        buf=c.create_string_buffer(size)
        out=c.create_string_buffer(n)
        assert enc(data,n,buf,size-1)==0
        assert enc(data,n,buf,size)==size and buf.raw==js
        assert dec(js,size,out,n)==n and out.raw==data
        assert dec(js,size-1,out,n)==0 and dec(js,size,out,n-1)==0
        assert dec(b'X'+js[1:],size,out,n)==0
    print('Native interoperability PASS')
