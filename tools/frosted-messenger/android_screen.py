"""Reads and taps the app on a disposable emulator, for the tests here."""
import os, re, subprocess, time, xml.etree.ElementTree as ET
P='tech.finux.frosted.sms'
def adb(*args):
    return subprocess.check_output(['adb',*args],text=True,stderr=subprocess.STDOUT)
def nodes():
    try:
        adb('shell','uiautomator','dump','/sdcard/frosted-alias-window.xml')
        return list(ET.fromstring(adb('shell','cat','/sdcard/frosted-alias-window.xml')).iter('node'))
    except (subprocess.CalledProcessError,ET.ParseError):
        return []
def text(n):
    return n.get('text','').casefold()
def click(n):
    b=list(map(int,re.findall(r'\d+',n.get('bounds',''))))
    if len(b)!=4: raise RuntimeError('Missing bounds')
    adb('shell','input','tap',str((b[0]+b[2])//2),str((b[1]+b[3])//2))
SHOTS='/tmp/frozen-shots'
os.makedirs(SHOTS,exist_ok=True)
def shot(name):
    time.sleep(1)
    with open(SHOTS+'/'+name+'.png','wb') as f:f.write(subprocess.check_output(['adb','exec-out','screencap','-p']))
def scroll(ns,down):
    """Our own screens can be taller than this small emulator."""
    n=next((n for n in ns if n.get('package')==P and n.get('scrollable')=='true'),None)
    if n is None:return
    l,t,r,b=map(int,re.findall(r'\d+',n.get('bounds','')))
    x,high,low=(l+r)//2,t+(b-t)//5,b-(b-t)//5
    adb('shell','input','swipe',str(x),str(low if down else high),str(x),str(high if down else low),'400')
def wait_for(predicate,desc,seconds=80,handle=None):
    end=time.monotonic()+seconds
    tries=0
    while time.monotonic()<end:
        ns=nodes()
        result=next((n for n in ns if predicate(n)),None)
        if result is not None:return result
        if handle:handle(ns)
        tries+=1
        if tries%3==0:scroll(ns,tries//12%2==0)
        time.sleep(.5)
    print('Failed screen:',[(n.get('package'),n.get('resource-id'),n.get('text')) for n in nodes() if n.get('text') and n.get('password')!='true'])
    raise RuntimeError(desc)
def is_text(s,pkg=P):return lambda n:text(n)==s.casefold() and (pkg is None or n.get('package')==pkg)
def dismiss_known(ns):
    for n in ns:
        t=text(n)
        rid=n.get('resource-id','')
        pkg=n.get('package','')
        if (pkg==P and t in ['later','continue']) or ('permissioncontroller' in pkg and rid.endswith((':id/permission_allow_button',':id/permission_allow_foreground_only_button'))) or (pkg==P and rid.endswith(':id/button1') and t in ['ok','continue','allow']):
            click(n);return
def type_text(n,value):
    click(n)
    adb('shell','input','text',value)
def fields():
    wait_for(lambda n:n.get('class')=='android.widget.EditText','No edit fields')
    return [n for n in nodes() if n.get('class')=='android.widget.EditText' and n.get('package')==P]
