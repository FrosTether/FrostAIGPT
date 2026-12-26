#!/usr/bin/env python3
"""Exercise the real Android name/password/file-picker workflow on an isolated CI emulator."""
import subprocess, time, re, xml.etree.ElementTree as ET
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
def wait_for(predicate,desc,seconds=80,handle=None):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        ns=nodes()
        result=next((n for n in ns if predicate(n)),None)
        if result is not None:return result
        if handle:handle(ns)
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
def assert_sms_denied():
    state=adb('shell','dumpsys','package',P)
    for perm in ['READ_SMS','RECEIVE_SMS','SEND_SMS','RECEIVE_MMS','READ_PHONE_STATE']:
        if re.search(r'android.permission.'+perm+r': granted=true', state):
            raise RuntimeError('Unexpected sensitive permission grant: '+perm)
assert_sms_denied()
# Enter ordinary Welcome with no SMS, phone or contacts runtime permissions.
click(wait_for(is_text('continue'),'Welcome Continue'))
click(wait_for(is_text('Chat'),'Chat tab did not appear without SMS',handle=dismiss_known))
wait_for(is_text('Create Qoin.me / Frost.me WAV'),'Named WAV action missing')
assert_sms_denied()
# Phone must show the optional role step, not force a permission prompt.
click(wait_for(is_text('Phone'),'Phone tab'))
wait_for(is_text('Choose Frosted as default SMS app'),'Default role must precede SMS permissions')
assert_sms_denied()
click(wait_for(is_text('Continue to Chat without SMS'),'Continue without carrier SMS'))
click(wait_for(is_text('Create Qoin.me / Frost.me WAV'),'Named WAV action missing'))
def fill(index,value):
    fs=fields()
    if len(fs)!=3:raise RuntimeError('Expected name and two password fields; got '+str(len(fs)))
    type_text(fs[index],value)
    # Reacquire fresh bounds after the IME resizes the dialog.
    adb('shell','input','keyevent','4')
    wait_for(is_text('MAKE SOUND KEY'),'Create dialog closed unexpectedly')
fill(0,'ci-alias')
fill(1,'fixturepassword2026')
fill(2,'fixturepassword2026')
click(wait_for(is_text('Make sound key'),'Create WAV button'))
# Android DocumentsUI picker, choose default local storage and save. The filename is proposed by app.
save=wait_for(lambda n:text(n)=='save' and 'documentsui' in n.get('package',''),'Android file-save picker missing',seconds=90)
click(save)
# File may land in Downloads or Documents; both paths are isolated disposable storage.
end=time.monotonic()+70
path=''
while time.monotonic()<end:
    paths=adb('shell','find /sdcard/Download /sdcard/Documents -name ci-alias.frost.me.wav 2>/dev/null || true').strip().splitlines()
    path=next((x for x in paths if x.startswith('/sdcard/') and x.endswith('ci-alias.frost.me.wav')),'')
    if path and adb('shell','stat','-c','%s',path).strip().isdigit() and int(adb('shell','stat','-c','%s',path).strip())>44:break
    time.sleep(1)
if not path:raise RuntimeError('Expected named encrypted WAV not created in local storage.')
# Pull only a disposable fixture and check actual RIFF bytes.
subprocess.run(['adb','pull',path,'/tmp/frosted-alias-ci.wav'],check=True)
with open('/tmp/frosted-alias-ci.wav','rb') as f:
    if f.read(4)!=b'RIFF':raise RuntimeError('Saved backup is not WAV')
# Open through app's real Android Documents UI. The most recently saved file should be visible.
click(wait_for(is_text('Open private WAV (device or Drive)'),'Unlock action missing'))
click(wait_for(lambda n:text(n)=='ci-alias.frost.me.wav' and 'documentsui' in n.get('package',''),'Saved document not visible in picker',seconds=70))
fs=fields()
if len(fs)!=1:raise RuntimeError('Expected one password field')
type_text(fs[0],'fixturepassword2026')
adb('shell','input','keyevent','4')
click(wait_for(is_text('Unlock'),'Confirm unlock'))
wait_for(lambda n:'ci-alias.qoin.me' in text(n) and 'ci-alias.frost.me' in text(n) and 'registry not verified' in text(n),'Alias not restored from WAV',seconds=90)
assert_sms_denied()
print('Actual Android cold start with SMS denied -> create -> save -> reopen both aliases passed; Phone role remains optional.')
